/**
 * card.js — one source card (layout A): thumbnail · badge + title ·
 * ✎ rename · quality select · split Download button, plus its job states.
 */

import { h } from './popover.js';
import { openListbox } from './listbox.js';
import { openMenu } from './menu.js';
import {
  formatDuration, optionShort, optionLabel, sizeLabel, humanSize,
  progressText, progressFraction, recordingParts,
} from './format.js';

const BADGES = { fmt: 'FMT', hls: 'HLS', file: 'FILE', dash: 'DASH' };
const LARGE_KBPS = 20000; // HLS above this asks before starting (≈ 4K)

/** Site thumbnails that failed to load this session (shown as the frame instead). */
const brokenThumbs = new Set();

function thumbEl(source, a) {
  const wrap = h('div', { class: 'thumb', 'aria-hidden': 'true' });
  const site = source.thumbnail && !brokenThumbs.has(source.thumbnail) ? source.thumbnail : null;
  const src = site || source.frame;
  if (src) {
    const img = h('img', { class: 'cover', src, alt: '', referrerpolicy: 'no-referrer' });
    img.addEventListener('error', () => {
      if (site) {
        brokenThumbs.add(site);
        if (source.frame) { img.src = source.frame; return; }
        if (a && a.thumbBroken) a.thumbBroken(source.id); // ask for a frame of the video
      }
      img.remove();
      wrap.prepend(document.createTextNode('▶'));
    });
    wrap.appendChild(img);
  } else {
    wrap.appendChild(document.createTextNode('▶'));
  }
  if (source.favicon) {
    const ico = h('img', { class: 'site', src: source.favicon, alt: '' });
    ico.addEventListener('error', () => ico.remove());
    wrap.appendChild(ico);
  }
  if (source.live) wrap.appendChild(h('span', { class: 'dur live', text: 'LIVE' }));
  else {
    const dur = formatDuration(source.duration);
    if (dur) wrap.appendChild(h('span', { class: 'dur', text: dur }));
  }
  return wrap;
}

function selectedOption(source, view) {
  return source.options.find((o) => o.id === view.selectedId)
    || source.options.find((o) => o.id === source.defaultOption)
    || source.options[0] || null;
}

function detailsEl(source, option, a) {
  const rows = [
    ['Type', BADGES[source.kind] + (option && option.group === 'video' ? ' · video only' : option && option.group === 'audio' ? ' · audio only' : '')],
    ['Format', option ? optionLabel(option) : '—'],
    ['Bitrate', option && option.bitrateKbps ? option.bitrateKbps + ' kbps' : '—'],
    ['Size', option ? sizeLabel(option) || 'unknown' : '—'],
    ['Site', source.site || '—'],
  ];
  const url = option ? option.url || option.hlsVariantUrl : source.urls && source.urls[0];
  const dl = h('dl', { class: 'details' });
  for (const [k, v] of rows) dl.append(h('dt', { text: k }), h('dd', { text: v, title: v }));
  if (url) {
    dl.appendChild(h('div', { class: 'url-row' },
      h('code', { text: url, title: url }),
      h('button', { class: 'link-btn', text: 'Copy', onclick: () => a.copy(url) })));
  }
  return dl;
}

/**
 * @param {object} source  from the SW (background/sources.js)
 * @param {object} view    {job, finished, failed, selectedId, renaming, detailsOpen, whyOpen, confirming}
 * @param {object} ctx     {settings, actions}
 * @returns {HTMLElement}
 */
/** Value shown in the closed quality dropdown: "1080p", "192k", "audio", "—". */
function selValue(o) {
  if (!o) return '—';
  if (o.height) return o.height + 'p';
  if (o.group === 'audio') return o.bitrateKbps ? o.bitrateKbps + 'k' : 'audio';
  return '—';
}

export function renderCard(source, view, ctx) {
  const a = ctx.actions;
  const option = selectedOption(source, view);
  const name = source.customName || source.title || 'Untitled video';

  // ---- title row
  const titleRow = h('div', { class: 'title-row' });
  if (view.renaming) {
    const input = h('input', { class: 'title-input', type: 'text', value: name, 'aria-label': 'File name' });
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') { e.preventDefault(); a.rename(source.id, input.value); }
      else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); a.stopRename(source.id); }
    });
    input.addEventListener('blur', () => a.stopRename(source.id));
    titleRow.appendChild(input);
    queueMicrotask(() => { input.focus(); input.select(); });
  } else {
    titleRow.appendChild(h('div', { class: 'title', title: name },
      h('span', { class: 'badge ' + source.kind, text: BADGES[source.kind] || '?' }),
      name,
      source.noSound ? h('span', { class: 'tag-nosound', text: 'no sound' }) : null));
  }
  titleRow.appendChild(h('button', {
    class: 'x-btn', title: 'Hide from list', 'aria-label': 'Hide from list', text: '✕',
    onclick: () => a.hide(source.id),
  }));

  const body = h('div', { class: 'body' }, titleRow);
  const job = view.job;

  // ---- states that replace the controls row
  if (source.locked) {
    body.appendChild(h('div', { class: 'state-line' },
      h('span', { class: 'locked', text: '🔒 Locked by the site' }),
      h('button', { class: 'link-btn', text: view.whyOpen ? 'Hide' : 'Why?', onclick: () => a.toggleWhy(source.id) })));
    if (view.whyOpen) body.appendChild(h('div', { class: 'why', text: source.locked.hint }));
  } else if (job) {
    if (job.kind !== 'live') body.appendChild(h('div', { class: 'bar' }, h('i')));
    body.appendChild(h('div', { class: 'state-line' },
      h('span', { class: 'grow prog-text' + (job.kind === 'live' ? ' rec' : '') }),
      jobButton(job, a.cancel, a.stop)));
    patchProgress(body, job);
  } else if (view.confirming && option) {
    body.appendChild(h('div', { class: 'state-line' },
      h('span', { class: 'grow confirm', text: (sizeLabel(option) || optionLabel(option)) + ' — continue?' }),
      h('button', { class: 'btn primary', text: 'Continue', onclick: () => a.download(source, option.id, 'av', view.confirmSaveAs, true) }),
      h('button', { class: 'btn', text: 'Cancel', onclick: () => a.confirm(source.id, false) })));
  } else if (view.failed) {
    body.appendChild(h('div', { class: 'state-line' },
      h('span', { class: 'grow err', title: view.failed.error, text: '✕ ' + view.failed.error }),
      h('button', { class: 'btn', text: 'Retry', onclick: () => a.download(source, option && option.id, view.failed.mode || 'av', false) })));
  } else if (view.finished && ctx.settings.showFinished) {
    body.appendChild(h('div', { class: 'state-line' },
      h('span', { class: 'grow ok', text: '✓ Downloaded' + (view.finished.sizeBytes ? ' · ' + humanSize(view.finished.sizeBytes) : '') }),
      view.finished.downloadId != null ? h('button', { class: 'link-btn', text: 'Show', onclick: () => a.showFile(view.finished.downloadId) }) : null,
      h('button', { class: 'link-btn', text: 'Again', onclick: () => a.clearFinished(source.id) })));
  } else if (!source.options.length) {
    body.appendChild(h('div', { class: 'state-line' },
      h('span', { class: 'grow', text: source.probeFailed ? 'Couldn’t read this stream' : 'Checking stream…' })));
  } else {
    // ---- normal controls: ✎ · quality · split button
    const sel = h('button', {
      class: 'select', title: option ? optionLabel(option) : '', 'aria-haspopup': 'listbox', 'aria-expanded': 'false',
    }, (option && option.container) || '', h('b', { text: selValue(option) }), '▾');
    sel.addEventListener('click', () => openListbox(sel, source.options, option && option.id, (id) => a.select(source.id, id)));

    const more = h('button', { class: 'more', title: 'More', 'aria-label': 'More download options', 'aria-haspopup': 'menu', text: '▾' });
    more.addEventListener('click', () => openMenu(more, source.live ? [
      { label: 'Record', onClick: () => a.download(source, option.id, 'av', false) },
      'sep',
      { label: 'Copy URL', onClick: () => a.copy(option.hlsVariantUrl) },
      { label: view.detailsOpen ? 'Hide details' : 'Details', hint: 'format, source', onClick: () => a.toggleDetails(source.id) },
    ] : [
      { label: 'Download', onClick: () => a.download(source, option.id, 'av', false) },
      { label: 'Download as…', hint: 'pick folder', onClick: () => a.download(source, option.id, 'av', true) },
      {
        label: 'Download as MP3',
        disabled: !source.options.some((o) => o.mp3Kbps),
        title: source.options.some((o) => o.mp3Kbps) ? 'quality set in Settings' : 'this video has no sound',
        onClick: () => a.download(source, option.id, 'audio', false),
      },
      'sep',
      { label: 'Copy URL', onClick: () => a.copy(option.url || option.hlsVariantUrl) },
      { label: view.detailsOpen ? 'Hide details' : 'Details', hint: 'format, size, source', onClick: () => a.toggleDetails(source.id) },
    ]));

    body.appendChild(h('div', { class: 'ctl' },
      h('button', { class: 'sq', title: 'Rename', 'aria-label': 'Rename', text: '✎', onclick: () => a.startRename(source.id) }),
      sel,
      h('div', { class: 'split' },
        h('button', {
          class: 'main' + (source.live ? ' rec' : ''), title: optionShort(option), text: source.live ? '● Record' : '⤓ Get',
          onclick: () => a.download(source, option.id, 'av', false),
        }),
        more)));
  }

  if (view.detailsOpen && !source.locked) body.appendChild(detailsEl(source, option, a));

  return h('div', { class: 'card', role: 'listitem', 'data-id': source.id }, thumbEl(source, a), body);
}

/**
 * Update a card's (or strip row's) progress bar and text in place. Progress
 * ticks use this instead of a rebuild, so the Cancel button under the
 * pointer or keyboard focus survives.
 */
export function patchProgress(root, job, suffix = '') {
  const bar = root.querySelector('.bar');
  const text = root.querySelector('.prog-text');
  if (bar) {
    const frac = progressFraction(job);
    bar.classList.toggle('indet', frac == null);
    bar.firstChild.style.width = frac == null ? '' : Math.round(frac * 100) + '%';
  }
  if (text && job.kind === 'live') { patchRecording(text, job, suffix); return; }
  const prefix = job.option && job.option.mp3Kbps ? '' : job.mode === 'audio' ? 'Audio · ' : '';
  if (text) text.textContent = prefix + progressText(job) + suffix;
}

/** What each recording's timer showed last, and when: `{seconds, at}`. */
const shown = new Map();

/** "● Recording 12:34 · 210 MB": a red dot, the time in bold, the rest quiet. */
function patchRecording(text, job, suffix) {
  const now = Date.now();
  const r = recordingParts(job, now, shown.get(job.id) || null);
  shown.set(job.id, { seconds: r.seconds, at: now });
  text.classList.toggle('saving', r.saving);
  const parts = r.saving
    ? ['Saving recording · ', h('b', { class: 'rec-time', text: r.time })]
    : [h('span', { class: 'rec-dot', text: '●' }), ' Recording ', h('b', { class: 'rec-time', text: r.time }),
      r.meta && h('span', { class: 'rec-meta', text: ' · ' + r.meta })];
  if (suffix) parts.push(h('span', { class: 'rec-meta', text: suffix }));
  // Drop the gaps: replaceChildren would print a null as text.
  text.replaceChildren(...parts.filter(Boolean));
}

/** True when starting this option should ask first (very large HLS). */
export function needsConfirm(source, option) {
  return source.kind === 'hls' && !source.live && option && (option.bitrateKbps || 0) > LARGE_KBPS;
}

/** Cancel for a download, Stop for a recording, nothing while saving. */
export function jobButton(job, onCancel, onStop) {
  if (job.state === 'saving' || job.stopping) return null;
  if (job.kind === 'live') return h('button', { class: 'btn', text: 'Stop', onclick: () => onStop(job.id) });
  return h('button', { class: 'btn', text: 'Cancel', onclick: () => onCancel(job.id) });
}
