/**
 * strip.js — "Downloads" strip: active jobs whose card isn't in this tab's
 * list (page navigated, list cleared, card hidden, History → Retry, or the
 * job belongs to another tab). Only the Cancel button stops a job.
 */

import { h } from './popover.js';
import { patchProgress, jobButton } from './card.js';

/**
 * @param {HTMLElement} container
 * @param {object[]} jobs                    active jobs (all tabs)
 * @param {(job: object) => boolean} hasCard  true when the job shows on a card here
 * @param {(jobId: string) => void} onCancel
 * @param {(jobId: string) => void} [onStop]  stop a recording
 */
export function renderStrip(container, jobs, hasCard, onCancel, onStop) {
  const orphans = jobs.filter((j) => !hasCard(j));
  container.hidden = orphans.length === 0;
  if (!container.querySelector('h3')) container.prepend(h('h3', { text: 'Downloads' }));
  const keep = new Set(orphans.map((j) => j.id));
  for (const row of container.querySelectorAll('.strip-row')) {
    if (!keep.has(row.dataset.job)) row.remove();
  }
  for (const job of orphans) {
    const meta = job.meta || {};
    const sig = job.state + (job.stopping ? ':stopping' : '');
    let row = container.querySelector(`.strip-row[data-job="${CSS.escape(job.id)}"]`);
    if (row && row.dataset.sig !== sig) { row.remove(); row = null; }
    if (!row) {
      const mini = meta.thumbnail
        ? h('img', { class: 'mini', src: meta.thumbnail, alt: '', referrerpolicy: 'no-referrer' })
        : h('div', { class: 'mini' });
      if (mini.tagName === 'IMG') mini.addEventListener('error', () => mini.replaceWith(h('div', { class: 'mini' })));
      row = h('div', { class: 'strip-row', 'data-job': job.id, 'data-sig': sig },
        mini,
        h('div', { class: 'grow' },
          h('span', { class: 'name', title: meta.name || job.filename, text: meta.name || job.filename }),
          job.kind === 'live' ? null : h('div', { class: 'bar' }, h('i')),
          h('span', { class: 'sub prog-text' })),
        jobButton(job, onCancel, onStop || onCancel));
      container.appendChild(row);
    }
    patchProgress(row, job, meta.site ? ' · ' + meta.site : '');
  }
}
