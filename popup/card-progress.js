/**
 * card-progress.js — a running job's progress bar, text and button, shared by
 * source cards and strip rows.
 */

import { h } from './popover.js';
import { mark } from './icons.js';
import { progressText, progressFraction, recordingParts } from './format.js';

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
    : [mark('record', '●', 'rec-dot'), ' Recording ', h('b', { class: 'rec-time', text: r.time }),
      r.meta && h('span', { class: 'rec-meta', text: ' · ' + r.meta })];
  if (suffix) parts.push(h('span', { class: 'rec-meta', text: suffix }));
  // Drop the gaps: replaceChildren would print a null as text.
  text.replaceChildren(...parts.filter(Boolean));
}

/** Cancel for a download, Stop for a recording, nothing while saving. */
export function jobButton(job, onCancel, onStop) {
  if (job.state === 'saving' || job.stopping) return null;
  if (job.kind === 'live') return h('button', { class: 'btn', text: 'Stop', onclick: () => onStop(job.id) });
  return h('button', { class: 'btn', text: 'Cancel', onclick: () => onCancel(job.id) });
}
