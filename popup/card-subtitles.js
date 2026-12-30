/** card-subtitles.js — the subtitle line of a card: pick a track, save it. */

import { ytRow } from './card-yt.js';

export function subtitleRow(h, source, view, a) {
  const list = h('select', {
    class: 'sub-list', 'aria-label': 'Subtitle track',
    onchange: (e) => a.pickSubtitle(source.id, e.target.value),
  });
  for (const t of source.subtitles) {
    const lang = t.lang && t.lang !== t.name ? ` (${t.lang})` : '';
    list.appendChild(h('option', { value: t.id, text: t.name + lang + (t.forced ? ', forced' : '') }));
  }
  const chosen = view.subtitleId || source.subtitles[0].id;
  list.value = chosen;

  const helper = source.subtitles[0].format === 'yt';
  const busy = helper ? view.ytSub?.state === 'running' : view.sub === 'saving';
  const line = h('div', { class: 'state-line sub-line' }, list,
    h('button', { class: 'link-btn', text: busy ? 'Saving…' : 'Save subtitles', onclick: () => { if (!busy) (helper ? a.ytStart(source.id, false, chosen) : a.saveSubtitle(source.id, chosen)); } }));
  if (view.sub && !busy) line.appendChild(h('span', { text: view.sub === 'saved' ? 'Saved.' : view.sub }));
  // What became of a yt-dlp job: progress, setup, sign-in or the result.
  if (helper && view.ytSub && !busy) return h('div', {}, line, ytRow(h, source, view.ytSub, a, view.ytSub.subtitleId));
  return line;
}
