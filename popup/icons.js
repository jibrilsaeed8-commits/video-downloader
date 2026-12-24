/**
 * icons.js — the popup's icons, drawn as SVG in the colour of the text around
 * them. They are not characters: a Linux system may have no symbol or emoji
 * font, and a button holding only a character would then show an empty box.
 */

import { h } from './popover.js';

const SVG = 'http://www.w3.org/2000/svg';

/** Icon name → its outline on a 24 by 24 grid. */
export const ICONS = {
  back: 'M19 12H5M11 6l-6 6 6 6',
  refresh: 'M20 11a8 8 0 1 0-2.3 6.7M20 5v6h-6',
  close: 'M6 6l12 12M18 6L6 18',
  settings: 'M12 9a3 3 0 1 0 0 6 3 3 0 0 0 0-6zM12 5a7 7 0 1 0 0 14 7 7 0 0 0 0-14z'
    + 'M12 2v3M12 19v3M2 12h3M19 12h3M4.9 4.9L7 7M17 17l2.1 2.1M4.9 19.1L7 17M17 7l2.1-2.1',
  history: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM12 7v5l3.5 2',
  folder: 'M3 7a2 2 0 0 1 2-2h4l2 2.5h8a2 2 0 0 1 2 2V17a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z',
  trash: 'M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13M10 11v5M14 11v5',
  rename: 'M4 20l1-4.5L16.5 4 20 7.5 8.5 19zM14 6.5l3.5 3.5',
  download: 'M12 4v12M6.5 10.5L12 16l5.5-5.5M5 20h14',
  check: 'M5 12.5l4.5 4.5L19 7',
  lock: 'M6 11h12v9H6zM8.5 11V8a3.5 3.5 0 0 1 7 0v3',
  down: 'M2 7h20L12 19z',
  play: 'M7 4.5v15L19 12z',
  record: 'M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20z',
};

/** A new SVG element with the named icon. Its size and lines are set in popup.css. */
export function icon(name) {
  if (!ICONS[name]) throw new Error('No such icon: ' + name);
  const svg = document.createElementNS(SVG, 'svg');
  svg.setAttribute('class', 'icon icon-' + name);
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('aria-hidden', 'true');
  const path = document.createElementNS(SVG, 'path');
  path.setAttribute('d', ICONS[name]);
  svg.appendChild(path);
  return svg;
}

/**
 * An icon that stands beside words, such as the tick in "✓ Downloaded". The
 * character stays in the text (for copying and for screen readers) at size
 * zero, and the drawing is what shows.
 */
export function mark(name, char, className = '') {
  return h('span', { class: 'mark' + (className && ' ' + className) }, char, icon(name));
}

/** Draw the icons of the buttons written in popup.html (`data-icon="name"`). */
export function fillIcons(root) {
  for (const el of root.querySelectorAll('[data-icon]')) el.prepend(icon(el.dataset.icon));
}
