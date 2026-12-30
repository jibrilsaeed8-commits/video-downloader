/** card-subtitles.js — the subtitle line of a card: pick a track, save it. */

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

  const busy = view.sub === 'saving';
  const line = h('div', { class: 'state-line sub-line' }, list,
    h('button', { class: 'link-btn', text: busy ? 'Saving…' : 'Save subtitles', onclick: () => { if (!busy) a.saveSubtitle(source.id, chosen); } }));
  if (view.sub && !busy) line.appendChild(h('span', { text: view.sub === 'saved' ? 'Saved.' : view.sub }));
  return line;
}
