/**
 * history.js — the 🕘 view: past downloads, newest first (last 200,
 * stored in the browser only).
 */

import { h } from './popover.js';
import { humanSize, relativeTime } from './format.js';

export async function mount(container, api) {
  const [{ history }, { settings }] = await Promise.all([api.send('getHistory'), api.send('getSettings')]);

  if (!settings.keepHistory && history.length === 0) {
    container.replaceChildren(h('div', { class: 'empty', text: 'History is off — turn it on in Settings.' }));
    return;
  }
  if (history.length === 0) {
    container.replaceChildren(h('div', { class: 'empty', text: 'No downloads yet.' }));
    return;
  }

  const rows = history.map((e) => {
    const mini = e.thumbnail
      ? h('img', { class: 'mini', src: e.thumbnail, alt: '', referrerpolicy: 'no-referrer' })
      : h('div', { class: 'mini' });
    if (mini.tagName === 'IMG') mini.addEventListener('error', () => mini.replaceWith(h('div', { class: 'mini' })));
    const status = e.ok
      ? [h('span', { class: 'ok', text: '✓ ' }), [humanSize(e.sizeBytes), e.site, relativeTime(e.finishedAt)].filter(Boolean).join(' · ')]
      : [h('span', { class: 'err', text: '✕ ' }), 'failed: ' + (e.error || 'unknown') + ' · ' + relativeTime(e.finishedAt)];
    const action = e.ok || e.live
      ? (e.downloadId != null ? h('button', {
        class: 'link-btn', text: 'Show',
        onclick: () => api.send('showFile', { downloadId: e.downloadId }).catch((err) => api.toast(err.message, true)),
      }) : null)
      : h('button', {
        class: 'link-btn', text: 'Retry',
        onclick: async () => {
          try { await api.send('retry', { historyId: e.id }); api.toast('Retrying…'); api.back(); } catch (err) { api.toast(err.message, true); }
        },
      });
    return h('div', { class: 'hrow' },
      mini,
      h('div', { class: 'grow' },
        h('div', { class: 'name', title: e.filename || e.name, text: e.name || e.filename }),
        h('div', { class: 'muted', title: e.error || '' }, ...status)),
      action);
  });

  container.replaceChildren(
    h('div', { class: 'row-actions', style: 'justify-content:space-between;align-items:center' },
      h('span', { class: 'muted', text: settings.keepHistory ? history.length + (history.length === 1 ? ' download' : ' downloads') : 'History is off — showing what was kept' }),
      h('button', {
        class: 'link-btn', text: 'Clear',
        onclick: async () => {
          if (!confirm('Clear the download history? Files are not deleted.')) return;
          await api.send('clearHistory');
          mount(container, api);
        },
      })),
    h('div', { class: 'sec', style: 'padding:4px 10px' }, rows),
    h('div', { class: 'muted', text: 'Kept in this browser only, last 200 downloads.' }),
  );
}
