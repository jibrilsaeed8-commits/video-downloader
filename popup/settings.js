/**
 * settings.js — the ⚙ view. Every control saves immediately.
 */

import { h } from './popover.js';
import { DEFAULT_SETTINGS } from '../background/settings.js';
import { sanitizeFolder } from '../background/filename-core.js';

export async function mount(container, api) {
  let s = (await api.send('getSettings')).settings;

  async function save(patch) {
    try {
      s = (await api.send('saveSettings', { settings: { ...s, ...patch } })).settings;
      api.onSettings(s);
    } catch (err) {
      api.toast(err.message, true);
    }
  }

  const check = (key, label) => h('label', { class: 'opt' },
    h('input', { type: 'checkbox', checked: !!s[key], onchange: (e) => save({ [key]: e.target.checked }) }),
    label);

  const select = (key, label, values) => {
    const sel = h('select', { class: 'r', 'aria-label': label, onchange: (e) => save({ [key]: isNaN(+e.target.value) ? e.target.value : +e.target.value }) },
      values.map(([v, text]) => h('option', { value: String(v), selected: String(s[key]) === String(v), text })));
    return h('label', { class: 'opt' }, label, sel);
  };

  const folder = h('input', {
    type: 'text', class: 'r', value: s.folder, placeholder: 'e.g. Videos', 'aria-label': 'Subfolder',
  });
  folder.addEventListener('change', () => {
    folder.value = sanitizeFolder(folder.value);
    save({ folder: folder.value });
  });

  const quality = h('div', { role: 'radiogroup', 'aria-label': 'Preferred quality' },
    [['highest', 'Highest'], ['1080', '1080p', '(good default)'], ['720', '720p'], ['480', '480p']].map(([v, label, note]) =>
      h('label', { class: 'opt' },
        h('input', { type: 'radio', name: 'quality', value: v, checked: s.quality === v, onchange: () => save({ quality: v }) }),
        label, note ? h('span', { class: 'muted', text: note }) : null)));

  container.replaceChildren(
    h('div', { class: 'sec' },
      h('h4', { text: 'Downloads' }),
      h('label', { class: 'opt' }, 'Subfolder', folder),
      h('div', { class: 'hint', style: 'margin-left:0', text: 'Inside your browser’s Downloads folder.' }),
      check('saveAs', 'Ask where to save each time'),
      check('notify', 'Notify when a download finishes'),
      check('liveFromStart', 'Record live streams from the oldest part still available'),
      select('maxConcurrent', 'Downloads at once', [1, 2, 3, 4, 5, 6].map((n) => [n, String(n)])),
      select('chunks', 'Parallel chunks per stream', [1, 2, 4, 6, 8, 12, 16].map((n) => [n, String(n)]))),
    h('div', { class: 'sec' },
      h('h4', { text: 'Preferred quality' }),
      quality,
      h('div', { class: 'hint', text: 'Pre-selects the closest match that has sound.' })),
    h('div', { class: 'sec' },
      h('h4', { text: 'Audio' }),
      select('audioQuality', 'MP3 quality', [['320', '320 kbps — best'], ['192', '192 kbps'], ['128', '128 kbps — smallest']]),
      h('div', { class: 'hint', text: 'Used by “Download as MP3”. Every quality is also in each video’s list.' })),
    h('div', { class: 'sec' },
      h('h4', { text: 'List' }),
      select('sort', 'Sort', [['smart', 'Smart'], ['newest', 'Newest first'], ['oldest', 'Oldest first']]),
      h('div', { class: 'hint', style: 'margin-left:0', text: 'Smart: the page’s main video first, then by size.' }),
      check('hideJunk', 'Hide tiny clips and ads')),
    h('div', { class: 'sec' },
      h('h4', { text: 'History' }),
      check('keepHistory', 'Keep a history of downloads'),
      check('showFinished', 'Show finished downloads in the list')),
    h('div', { class: 'sec row-actions', style: 'align-items:center' },
      h('button', {
        class: 'btn', text: 'Reset settings',
        onclick: async () => {
          if (!confirm('Reset all settings to their defaults?')) return;
          await save({ ...DEFAULT_SETTINGS });
          mount(container, api);
        },
      }),
      h('span', { class: 'muted', text: 'Video Downloader v' + chrome.runtime.getManifest().version })),
  );
}
