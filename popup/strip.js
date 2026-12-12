/**
 * strip.js — "Downloads" strip: active jobs whose card isn't in this tab's
 * list (page navigated, list cleared, card hidden, History → Retry, or the
 * job belongs to another tab). Only the Cancel button stops a job.
 */

import { h } from './popover.js';
import { progressText, progressFraction } from './format.js';

/**
 * @param {HTMLElement} container
 * @param {object[]} jobs                    active jobs (all tabs)
 * @param {(job: object) => boolean} hasCard  true when the job shows on a card here
 * @param {(jobId: string) => void} onCancel
 */
export function renderStrip(container, jobs, hasCard, onCancel) {
  const orphans = jobs.filter((j) => !hasCard(j));
  container.replaceChildren();
  container.hidden = orphans.length === 0;
  if (!orphans.length) return;
  container.appendChild(h('h3', { text: 'Downloads' }));
  for (const job of orphans) {
    const meta = job.meta || {};
    const frac = progressFraction(job);
    const bar = h('div', { class: 'bar' + (frac == null ? ' indet' : '') }, h('i'));
    if (frac != null) bar.firstChild.style.width = Math.round(frac * 100) + '%';
    const mini = meta.thumbnail
      ? h('img', { class: 'mini', src: meta.thumbnail, alt: '', referrerpolicy: 'no-referrer' })
      : h('div', { class: 'mini' });
    if (mini.tagName === 'IMG') mini.addEventListener('error', () => mini.replaceWith(h('div', { class: 'mini' })));
    container.appendChild(h('div', { class: 'strip-row', 'data-job': job.id },
      mini,
      h('div', { class: 'grow' },
        h('span', { class: 'name', title: meta.name || job.filename, text: meta.name || job.filename }),
        bar,
        h('span', { class: 'sub', text: progressText(job) + (meta.site ? ' · ' + meta.site : '') })),
      job.state === 'saving' ? null : h('button', { class: 'btn', text: 'Cancel', onclick: () => onCancel(job.id) })));
  }
}
