/**
 * menu.js — the ▾ menu next to a card's Download button.
 */

import { openPopover, closePopover, h } from './popover.js';

/**
 * @param {HTMLElement} anchor
 * @param {Array<'sep'|{label: string, onClick: Function, disabled?: boolean, title?: string, hint?: string}>} items
 */
export function openMenu(anchor, items) {
  const pop = h('div', { class: 'pop', role: 'menu' });
  const enabled = [];
  for (const it of items) {
    if (it === 'sep') { pop.appendChild(h('hr')); continue; }
    const el = h('div', {
      class: 'item' + (it.disabled ? ' disabled' : ''),
      role: 'menuitem',
      'aria-disabled': it.disabled ? 'true' : null,
      title: it.title || null,
      onclick: () => { if (it.disabled) return; closePopover(); it.onClick(); },
    }, h('span', { text: it.label }), it.hint ? h('span', { class: 'r', text: it.hint }) : null);
    pop.appendChild(el);
    if (!it.disabled) enabled.push(el);
  }
  let active = -1;
  const setActive = (i) => {
    enabled.forEach((e) => e.classList.remove('active'));
    active = (i + enabled.length) % enabled.length;
    enabled[active].classList.add('active');
  };
  openPopover(anchor, pop, {
    align: 'right',
    onKey(e) {
      if (e.key === 'ArrowDown') { e.preventDefault(); setActive(active + 1); }
      else if (e.key === 'ArrowUp') { e.preventDefault(); setActive(active - 1); }
      else if (e.key === 'Enter' && active >= 0) { e.preventDefault(); enabled[active].click(); }
    },
  });
}
