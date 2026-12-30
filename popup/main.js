/**
 * main.js — popup entry. Subscribes to the service worker over the `ui`
 * port, keeps a local copy of {sources, jobs}, and renders the card list,
 * the Downloads strip and the footer. Settings / History / "No video?"
 * views are loaded on demand.
 */

import { renderCard, needsConfirm, patchProgress } from './card.js';
import { renderStrip } from './strip.js';
import { closeIfDetached, closePopover } from './popover.js';
import { ACTIVE, keepCard } from './keep-card.js';
import { fillIcons } from './icons.js';
import { maxPopupHeight } from './format.js';
const $ = (id) => document.getElementById(id);

const state = {
  tabId: null,
  sources: [],
  hiddenCount: 0,
  jobs: new Map(),      // jobId → job (active, all tabs)
  settings: { showFinished: true },
  views: new Map(),     // sourceId → per-card UI state
  view: 'list',
  gotSnapshot: false,
  autoNoVideoDone: false,
  userActed: false,     // any click/key since the popup opened
};

// ---------------------------------------------------------------- messaging

async function send(type, payload = {}) {
  const res = await chrome.runtime.sendMessage({ type, ...payload });
  if (!res || !res.ok) throw new Error((res && res.error) || 'No response from the extension');
  return res;
}

let toastTimer = null;
function toast(msg, isError = false) {
  const t = $('toast');
  t.textContent = msg;
  t.className = 'toast' + (isError ? ' err' : '');
  t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { t.hidden = true; }, isError ? 4000 : 1800);
}

let port = null;
let retries = 0;

function connect() {
  port = chrome.runtime.connect({ name: 'ui' });
  port.onMessage.addListener(onPortMessage);
  port.onDisconnect.addListener(() => {
    port = null;
    // The service worker restarted: reconnect and get a fresh snapshot.
    if (retries < 5) setTimeout(connect, 300 * 2 ** retries++);
  });
  port.postMessage({ type: 'subscribe', tabId: state.tabId });
}

function onPortMessage(msg) {
  if (msg.type === 'snapshot') {
    retries = 0;
    state.sources = msg.sources;
    state.hiddenCount = msg.hiddenCount;
    state.jobs = new Map(msg.jobs.map((j) => [j.id, j]));
    if (!state.gotSnapshot) {
      state.gotSnapshot = true;
      markFinishedFromHistory();
      setTimeout(maybeAutoNoVideo, 1000);
    }
  } else if (msg.type === 'sourcesChanged') {
    state.sources = msg.sources;
    state.hiddenCount = msg.hiddenCount;
  } else if (msg.type === 'jobChanged') {
    onJobChanged(msg.job);
  }
  render();
}

function viewOf(sourceId) {
  if (!state.views.has(sourceId)) state.views.set(sourceId, {});
  return state.views.get(sourceId);
}

function onJobChanged(job) {
  if (ACTIVE.has(job.state)) { state.jobs.set(job.id, job); return; }
  state.jobs.delete(job.id);
  if (job.tabId !== state.tabId) return;
  const v = viewOf(job.sourceId);
  if (job.state === 'done') {
    v.finished = { downloadId: job.downloadId, sizeBytes: job.sizeBytes };
    v.failed = null;
  } else if (job.state === 'failed') {
    v.failed = { error: job.error || 'Download failed', mode: job.mode };
  }
}

/** Reopened popup: show "✓ Downloaded" for this page's finished cards. */
async function markFinishedFromHistory() {
  try {
    const { history } = await send('getHistory');
    const ids = new Set(state.sources.map((s) => s.id));
    for (const e of history.slice().reverse()) {
      const r = e.request || {};
      if (r.tabId !== state.tabId || !ids.has(r.sourceId) || !e.ok) continue;
      viewOf(r.sourceId).finished = { downloadId: e.downloadId, sizeBytes: e.sizeBytes };
    }
    render();
  } catch { /* history unavailable: cards stay idle */ }
}

/**
 * Open "No video?" by itself only on a page with nothing found — not after
 * the user cleared the list or while downloads are showing in the strip.
 */
function maybeAutoNoVideo() {
  if (state.autoNoVideoDone || state.userActed || state.view !== 'list') return;
  if (state.sources.length > 0 || state.jobs.size > 0) return;
  state.autoNoVideoDone = true;
  showView('nodetect');
}

// ---------------------------------------------------------------- card actions

const actions = {
  select(sourceId, optionId) {
    Object.assign(viewOf(sourceId), { selectedId: optionId, confirming: false, failed: null });
    render();
  },
  async download(source, optionId, mode, saveAs, confirmed = false) {
    const v = viewOf(source.id);
    const option = source.options.find((o) => o.id === optionId);
    if (mode === 'av' && !confirmed && needsConfirm(source, option)) {
      Object.assign(v, { confirming: true, confirmSaveAs: saveAs });
      render();
      return;
    }
    Object.assign(v, { confirming: false, failed: null, finished: null });
    render();
    try {
      const { job } = await send('download', { tabId: state.tabId, sourceId: source.id, optionId, mode, saveAs: saveAs === true });
      if (job && ACTIVE.has(job.state)) state.jobs.set(job.id, job);
      render();
    } catch (err) {
      toast(err.message, true);
    }
  },
  async cancel(jobId) {
    try { await send('cancel', { jobId }); } catch (err) { toast(err.message, true); }
  },
  async stop(jobId) {
    try { await send('stop', { jobId }); } catch (err) { toast(err.message, true); }
  },
  startRename(sourceId) { viewOf(sourceId).renaming = true; render(); },
  stopRename(sourceId) {
    const v = viewOf(sourceId);
    if (!v.renaming) return;
    v.renaming = false;
    render();
  },
  async rename(sourceId, name) {
    viewOf(sourceId).renaming = false;
    render();
    try { await send('rename', { tabId: state.tabId, sourceId, name }); } catch (err) { toast(err.message, true); }
  },
  thumbBroken(sourceId) {
    send('thumbBroken', { tabId: state.tabId, sourceId }).catch(() => {});
  },
  async hide(sourceId) {
    try { await send('hideSource', { tabId: state.tabId, sourceId }); } catch (err) { toast(err.message, true); }
  },
  async ytStart(sourceId, signIn, subtitleId) {
    try {
      await send('ytStart', { tabId: state.tabId, sourceId, signIn, subtitleId });
      await refreshYt();
    } catch (err) {
      toast(err.message, true);
    }
  },
  async ytCancel(videoId) {
    try { await send('ytCancel', { videoId }); await refreshYt(); } catch (err) { toast(err.message, true); }
  },
  pickSubtitle(sourceId, subtitleId) {
    Object.assign(viewOf(sourceId), { subtitleId, sub: null });
    render();
  },
  async saveSubtitle(sourceId, subtitleId) {
    const v = viewOf(sourceId);
    v.sub = 'saving';
    render();
    try {
      await send('saveSubtitle', { tabId: state.tabId, sourceId, subtitleId });
      v.sub = 'saved';
    } catch (err) {
      v.sub = err.message;
    }
    render();
  },
  toggleDetails(sourceId) { const v = viewOf(sourceId); v.detailsOpen = !v.detailsOpen; render(); },
  toggleWhy(sourceId) { const v = viewOf(sourceId); v.whyOpen = !v.whyOpen; render(); },
  confirm(sourceId, on) { viewOf(sourceId).confirming = on; render(); },
  clearFinished(sourceId) { viewOf(sourceId).finished = null; render(); },
  async copy(text) {
    try { await navigator.clipboard.writeText(text); toast('URL copied'); } catch { toast('Couldn’t copy', true); }
  },
  async showFile(downloadId) {
    try { await send('showFile', { downloadId }); } catch (err) { toast(err.message, true); }
  },
};

// ---------------------------------------------------------------- rendering

const cardSig = new Map(); // sourceId → signature of the last render

function jobForSource(sourceId) {
  let found = null;
  for (const j of state.jobs.values()) {
    if (j.sourceId === sourceId && j.tabId === state.tabId) found = j;
  }
  return found;
}

// yt-dlp jobs live in the background and are asked for, not pushed.
let ytJobs = {};
async function refreshYt() {
  const { jobs } = await send('ytStatus');
  if (JSON.stringify(jobs) === JSON.stringify(ytJobs)) return;
  ytJobs = jobs;
  render();
}
setInterval(() => { refreshYt().catch(() => {}); }, 1000);

function render() {
  if (state.view !== 'list') return;
  const cards = $('cards');
  const ctx = { settings: state.settings, actions };
  const seen = new Set();
  let prev = null;

  for (const source of state.sources) {
    seen.add(source.id);
    const view = { ...viewOf(source.id), job: jobForSource(source.id), yt: ytJobs[source.ytId], ytSub: ytJobs[source.ytId + ':sub'] };
    // Progress ticks don't rebuild the card (see patchProgress).
    const sig = JSON.stringify([source, { ...view, job: view.job && { ...view.job, progress: null } }, state.settings.showFinished]);
    let node = cards.querySelector(`.card[data-id="${CSS.escape(source.id)}"]`);
    // Don't rebuild a card while its title is being edited.
    if (!node || (cardSig.get(source.id) !== sig && !(viewOf(source.id).renaming && node.querySelector('.title-input')))) {
      const fresh = renderCard(source, view, ctx);
      if (node && view.job) patchProgress(node, view.job);
      // A running job's card that would look the same keeps its node, so the
      // Cancel button under the pointer isn't swapped out (see keep-card.js).
      if (!node || !keepCard(view.job, node.outerHTML, fresh.outerHTML)) {
        if (node) node.replaceWith(fresh); else cards.appendChild(fresh);
        node = fresh;
      }
      cardSig.set(source.id, sig);
    } else if (view.job) {
      patchProgress(node, view.job);
    }
    // Keep DOM order equal to the sorted order.
    if (prev ? prev.nextElementSibling !== node : cards.firstElementChild !== node) {
      if (prev) prev.after(node); else cards.prepend(node);
    }
    prev = node;
  }
  for (const node of [...cards.children]) {
    if (!seen.has(node.dataset.id)) { cardSig.delete(node.dataset.id); node.remove(); }
  }
  closeIfDetached();

  const visible = new Set(state.sources.map((s) => s.id));
  renderStrip($('strip'), [...state.jobs.values()], (j) => j.tabId === state.tabId && visible.has(j.sourceId), actions.cancel, actions.stop);

  const hl = $('hidden-link');
  hl.hidden = state.hiddenCount === 0;
  hl.textContent = state.hiddenCount + ' hidden — show';
  const n = state.sources.length;
  $('ftr-count').textContent = state.gotSnapshot ? (n === 1 ? '1 video' : n + ' videos') : '';
}

// ---------------------------------------------------------------- views

const VIEW_TITLES = { list: 'Video Downloader', settings: 'Settings', history: 'History', nodetect: 'No video?' };

async function showView(name) {
  closePopover();
  state.view = name;
  for (const v of ['list', 'settings', 'history', 'nodetect']) $('view-' + v).hidden = v !== name;
  $('hdr-title').textContent = VIEW_TITLES[name];
  $('hdr-back').hidden = name === 'list';
  $('ftr-novideo').classList.toggle('on', name === 'nodetect');
  if (name === 'list') { render(); return; }
  const container = $('view-' + name);
  container.replaceChildren();
  try {
    const mod = await import('./' + (name === 'nodetect' ? 'nodetect' : name) + '.js');
    await mod.mount(container, {
      send, toast, back: () => showView('list'), tabId: state.tabId,
      onSettings: (s) => { state.settings = s; cardSig.clear(); },
    });
  } catch (err) {
    container.textContent = 'Couldn’t open this view: ' + err.message;
  }
}

// ---------------------------------------------------------------- init

async function init() {
  fillIcons(document);
  // CSS can't do this: a popup is sized by its content, so 100vh in it is the
  // height it happens to have now, not the room on the screen.
  document.body.style.maxHeight = maxPopupHeight(screen.availHeight) + 'px';
  const override = new URLSearchParams(location.search).get('tab');
  if (override) {
    state.tabId = parseInt(override, 10);
  } else {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    state.tabId = tab ? tab.id : -1;
  }
  try { state.settings = (await send('getSettings')).settings; } catch { /* defaults */ }

  $('hdr-back').addEventListener('click', () => showView('list'));
  $('hdr-close').addEventListener('click', () => window.close());
  $('hdr-refresh').addEventListener('click', () => {
    cardSig.clear();
    if (port) port.postMessage({ type: 'subscribe', tabId: state.tabId }); else connect();
  });
  $('hidden-link').addEventListener('click', () => send('revealHidden', { tabId: state.tabId }).catch((e) => toast(e.message, true)));
  $('ftr-settings').addEventListener('click', () => showView(state.view === 'settings' ? 'list' : 'settings'));
  $('ftr-history').addEventListener('click', () => showView(state.view === 'history' ? 'list' : 'history'));
  $('ftr-novideo').addEventListener('click', () => showView(state.view === 'nodetect' ? 'list' : 'nodetect'));
  $('ftr-folder').addEventListener('click', () => send('openFolder').catch((e) => toast(e.message, true)));
  $('ftr-clear').addEventListener('click', () => send('clearList', { tabId: state.tabId }).catch((e) => toast(e.message, true)));

  const acted = () => { state.userActed = true; };
  document.addEventListener('pointerdown', acted, { capture: true, once: true });
  document.addEventListener('keydown', acted, { capture: true, once: true });

  connect();
  // A recording's timer ticks every second between the recorder's reports.
  setInterval(() => {
    if ([...state.jobs.values()].some((j) => j.state === 'recording' && !j.stopping)) render();
  }, 1000);
}

init();
