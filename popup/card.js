/**
 * card.js — one source card (layout A): thumbnail · badge + title ·
 * ✎ rename · quality select · split Download button, plus its job states.
 * The pieces live in card-*.js; this file picks which state the card is in.
 */

import { ytRow } from './card-yt.js';
import { subtitleRow } from './card-subtitles.js';
import { h } from './popover.js';
import { icon, mark } from './icons.js';
import { optionLabel, sizeLabel, humanSize } from './format.js';
import { thumbEl } from './card-thumb.js';
import { detailsEl, BADGES } from './card-details.js';
import { selectedOption, controlsRow } from './card-controls.js';
import { patchProgress, jobButton } from './card-progress.js';

export { patchProgress, jobButton };
export { needsConfirm } from './format.js';

function titleRow(source, view, name, a) {
  const row = h('div', { class: 'title-row' });
  if (view.renaming) {
    const input = h('input', { class: 'title-input', type: 'text', value: name, 'aria-label': 'File name' });
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') { e.preventDefault(); a.rename(source.id, input.value); }
      else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); a.stopRename(source.id); }
    });
    input.addEventListener('blur', () => a.stopRename(source.id));
    row.appendChild(input);
    queueMicrotask(() => { input.focus(); input.select(); });
  } else {
    row.appendChild(h('div', { class: 'title', title: name },
      h('span', { class: 'badge ' + source.kind, text: BADGES[source.kind] || '?' }),
      name,
      source.noSound ? h('span', { class: 'tag-nosound', text: 'no sound' }) : null));
  }
  row.appendChild(h('button', {
    class: 'x-btn', title: 'Hide from list', 'aria-label': 'Hide from list',
    onclick: () => a.hide(source.id),
  }, icon('close')));
  return row;
}

// ---- states that replace the controls row; each appends to the card body

function addLocked(body, source, view, a) {
  body.appendChild(h('div', { class: 'state-line' },
    h('span', { class: 'locked' }, mark('lock', '🔒'), ' Locked by the site'),
    h('button', { class: 'link-btn', text: view.whyOpen ? 'Hide' : 'Why?', onclick: () => a.toggleWhy(source.id) })));
  if (view.whyOpen) body.appendChild(h('div', { class: 'why', text: source.locked.hint }));
}

function addJob(body, job, a) {
  if (job.kind !== 'live') body.appendChild(h('div', { class: 'bar' }, h('i')));
  body.appendChild(h('div', { class: 'state-line' },
    h('span', { class: 'grow prog-text' + (job.kind === 'live' ? ' rec' : '') }),
    jobButton(job, a.cancel, a.stop)));
  patchProgress(body, job);
}

function addConfirm(body, source, option, view, a) {
  body.appendChild(h('div', { class: 'state-line' },
    h('span', { class: 'grow confirm', text: (sizeLabel(option) || optionLabel(option)) + ' — continue?' }),
    h('button', { class: 'btn primary', text: 'Continue', onclick: () => a.download(source, option.id, 'av', view.confirmSaveAs, true) }),
    h('button', { class: 'btn', text: 'Cancel', onclick: () => a.confirm(source.id, false) })));
}

function addFailed(body, source, option, view, a) {
  body.appendChild(h('div', { class: 'state-line' },
    h('span', { class: 'grow err', title: view.failed.error }, mark('close', '✕'), ' ' + view.failed.error),
    h('button', { class: 'btn', text: 'Retry', onclick: () => a.download(source, option && option.id, view.failed.mode || 'av', false) })));
}

function addFinished(body, source, view, a) {
  body.appendChild(h('div', { class: 'state-line' },
    h('span', { class: 'grow ok' }, mark('check', '✓'), ' Downloaded' + (view.finished.sizeBytes ? ' · ' + humanSize(view.finished.sizeBytes) : '')),
    view.finished.downloadId != null ? h('button', { class: 'link-btn', text: 'Show', onclick: () => a.showFile(view.finished.downloadId) }) : null,
    h('button', { class: 'link-btn', text: 'Again', onclick: () => a.clearFinished(source.id) })));
}

function addChecking(body, source) {
  body.appendChild(h('div', { class: 'state-line' },
    h('span', { class: 'grow', text: source.probeFailed ? 'Couldn’t read this stream' : 'Checking stream…' })));
}

/**
 * @param {object} source  from the SW (background/sources.js)
 * @param {object} view    {job, finished, failed, selectedId, renaming, detailsOpen, whyOpen, confirming}
 * @param {object} ctx     {settings, actions}
 * @returns {HTMLElement}
 */
export function renderCard(source, view, ctx) {
  const a = ctx.actions;
  const option = selectedOption(source, view);
  const name = source.customName || source.title || 'Untitled video';
  const body = h('div', { class: 'body' }, titleRow(source, view, name, a));
  const job = view.job;

  if (source.locked) addLocked(body, source, view, a);
  else if (job) addJob(body, job, a);
  else if (view.confirming && option) addConfirm(body, source, option, view, a);
  else if (view.failed) addFailed(body, source, option, view, a);
  else if (view.finished && ctx.settings.showFinished) addFinished(body, source, view, a);
  else if (!source.options.length) addChecking(body, source);
  else body.appendChild(controlsRow(source, option, view, a));

  // A locked card still has captions: the helper fetches those.
  if (source.subtitles && (!source.locked || source.ytId)) body.appendChild(subtitleRow(h, source, view, a));
  if (source.ytId) body.appendChild(ytRow(h, source, view.yt, a));

  if (view.detailsOpen && !source.locked) body.appendChild(detailsEl(source, option, a));

  return h('div', { class: 'card', role: 'listitem', 'data-id': source.id }, thumbEl(source, a), body);
}
