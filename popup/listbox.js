/**
 * listbox.js — the quality dropdown: options grouped Video + audio /
 * Video only — no sound / Audio only, size on the right, keyboard support.
 */

import { openPopover, closePopover, h } from './popover.js';
import { icon } from './icons.js';
import { optionLabel, sizeLabel } from './format.js';

const GROUPS = [
  ['av', 'Video + audio'],
  ['video', 'Video only — no sound'],
  ['audio', 'Audio only'],
];

/**
 * @param {HTMLElement} anchor
 * @param {object[]} options
 * @param {string|null} selectedId
 * @param {(optionId: string) => void} onPick
 */
export function openListbox(anchor, options, selectedId, onPick) {
  const pop = h('div', { class: 'pop', role: 'listbox', 'aria-label': 'Quality' });
  const items = [];
  for (const [group, label] of GROUPS) {
    const opts = options.filter((o) => o.group === group);
    if (!opts.length) continue;
    pop.appendChild(h('div', { class: 'grp', role: 'presentation', text: label }));
    for (const o of opts) {
      const item = h('div', {
        class: 'item', role: 'option', 'aria-selected': String(o.id === selectedId), 'data-id': o.id,
        onclick: () => { closePopover(); onPick(o.id); },
      }, o.id === selectedId ? icon('check') : null, h('span', { text: optionLabel(o), title: optionLabel(o) }), h('span', { class: 'r', text: sizeLabel(o) }));
      items.push(item);
      pop.appendChild(item);
    }
  }

  let active = Math.max(0, items.findIndex((i) => i.dataset.id === selectedId));
  const setActive = (i) => {
    items.forEach((it) => it.classList.remove('active'));
    active = (i + items.length) % items.length;
    items[active].classList.add('active');
    items[active].scrollIntoView({ block: 'nearest' });
  };

  openPopover(anchor, pop, {
    onKey(e) {
      if (e.key === 'ArrowDown') { e.preventDefault(); setActive(active + 1); }
      else if (e.key === 'ArrowUp') { e.preventDefault(); setActive(active - 1); }
      else if (e.key === 'Home') { e.preventDefault(); setActive(0); }
      else if (e.key === 'End') { e.preventDefault(); setActive(items.length - 1); }
      else if (e.key === 'Enter') { e.preventDefault(); items[active].click(); }
    },
  });
  if (items.length) setActive(active);
}
