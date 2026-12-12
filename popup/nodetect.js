/**
 * nodetect.js — the "No video?" panel: tips plus Force detection.
 */

import { h } from './popover.js';

export function mount(container, api) {
  const force = h('button', { class: 'btn primary', text: 'Force detection' });
  force.addEventListener('click', async () => {
    force.disabled = true;
    force.textContent = 'Rescanning…';
    try {
      await api.send('forceDetect', { tabId: api.tabId });
      setTimeout(() => api.back(), 1500);
    } catch (err) {
      api.toast(err.message, true);
      force.disabled = false;
      force.textContent = 'Force detection';
    }
  });

  container.replaceChildren(h('div', { class: 'sec panel' },
    h('h4', { text: 'Can’t see the video you want?' }),
    h('ul', null,
      h('li', { text: 'Press play (and skip any ads) — many sites only load the stream then.' }),
      h('li', { text: 'Pick a quality in the site’s own player to make it load.' }),
      h('li', { text: 'Protected (DRM) streams, such as Netflix, can’t be downloaded.' })),
    h('div', { class: 'row-actions' }, force, h('button', { class: 'btn', text: 'Close', onclick: () => api.back() })),
    h('p', { style: 'margin-top:8px', text: 'Force detection rescans the page and all its frames.' })));
}
