/**
 * card-controls.js — the normal controls row of a card: ✎ rename · quality
 * select · split Download button with its ▾ menu.
 */

import { h } from './popover.js';
import { openListbox } from './listbox.js';
import { openMenu } from './menu.js';
import { icon, mark } from './icons.js';
import { optionShort, optionLabel, optionUrl } from './format.js';

/** The option the card shows: the picked one, else the source's default, else the first. */
export function selectedOption(source, view) {
  return source.options.find((o) => o.id === view.selectedId)
    || source.options.find((o) => o.id === source.defaultOption)
    || source.options[0] || null;
}

/** Value shown in the closed quality dropdown: "1080p", "192k", "audio", "—". */
function selValue(o) {
  if (!o) return '—';
  if (o.height) return o.height + 'p';
  if (o.group === 'audio') return o.bitrateKbps ? o.bitrateKbps + 'k' : 'audio';
  return '—';
}

/** The ▾ menu of a card: record/download, MP3, copy the address, details. */
function menuItems(source, option, view, a) {
  const live = !!source.live;
  const hasSound = source.options.some((o) => o.mp3Kbps);
  return [
    { label: live ? 'Record' : 'Download', onClick: () => a.download(source, option.id, 'av', false) },
    live ? null : { label: 'Download as…', hint: 'pick folder', onClick: () => a.download(source, option.id, 'av', true) },
    {
      label: live ? 'Record as MP3' : 'Download as MP3',
      disabled: !hasSound,
      title: hasSound ? 'quality set in Settings' : (live ? 'this stream has no sound' : 'this video has no sound'),
      onClick: () => a.download(source, option.id, 'audio', false),
    },
    'sep',
    { label: 'Copy URL', onClick: () => a.copy(optionUrl(source, option)) },
    {
      label: view.detailsOpen ? 'Hide details' : 'Details',
      hint: live ? 'format, source' : 'format, size, source',
      onClick: () => a.toggleDetails(source.id),
    },
  ].filter(Boolean);
}

/** ✎ · quality select · split button (the card's normal state). */
export function controlsRow(source, option, view, a) {
  const sel = h('button', {
    class: 'select', title: option ? optionLabel(option) : '', 'aria-haspopup': 'listbox', 'aria-expanded': 'false',
  }, (option && option.container) || '', h('b', { text: selValue(option) }), icon('down'));
  sel.addEventListener('click', () => openListbox(sel, source.options, option && option.id, (id) => a.select(source.id, id)));

  const more = h('button', { class: 'more', title: 'More', 'aria-label': 'More download options', 'aria-haspopup': 'menu' }, icon('down'));
  more.addEventListener('click', () => openMenu(more, menuItems(source, option, view, a)));

  return h('div', { class: 'ctl' },
    h('button', { class: 'sq', title: 'Rename', 'aria-label': 'Rename', onclick: () => a.startRename(source.id) }, icon('rename')),
    sel,
    h('div', { class: 'split' },
      h('button', {
        class: 'main' + (source.live ? ' rec' : ''), title: optionShort(option),
        onclick: () => a.download(source, option.id, 'av', false),
      }, source.live ? mark('record', '●') : mark('download', '⤓'), source.live ? ' Record' : ' Get'),
      more));
}
