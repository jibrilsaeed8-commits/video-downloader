/**
 * popover.js — one floating panel at a time (quality listbox or ▾ menu),
 * positioned under its anchor, flipped up when there's no room, closed on
 * outside click, Esc, scroll or when its anchor leaves the DOM.
 */

let current = null;

export function closePopover() {
  if (!current) return;
  const { el, anchor, onClose, cleanup } = current;
  current = null;
  cleanup();
  el.remove();
  anchor.classList.remove('open');
  anchor.setAttribute('aria-expanded', 'false');
  if (onClose) onClose();
}

/**
 * @param {HTMLElement} anchor
 * @param {HTMLElement} el      the popover element (class "pop")
 * @param {{align?: 'left'|'right', onClose?: Function, onKey?: (e: KeyboardEvent) => void}} [opts]
 */
export function openPopover(anchor, el, opts = {}) {
  closePopover();
  document.body.appendChild(el);
  anchor.classList.add('open');
  anchor.setAttribute('aria-expanded', 'true');

  const a = anchor.getBoundingClientRect();
  const vw = document.documentElement.clientWidth;
  const vh = document.documentElement.clientHeight;
  el.style.maxHeight = Math.max(120, Math.min(320, vh - 16)) + 'px';
  const r = el.getBoundingClientRect();
  let left = opts.align === 'right' ? a.right - r.width : a.left;
  left = Math.max(6, Math.min(left, vw - r.width - 6));
  let top = a.bottom + 4;
  if (top + r.height > vh - 6) top = Math.max(6, a.top - r.height - 4);
  el.style.left = left + 'px';
  el.style.top = top + 'px';

  const onDocDown = (e) => {
    if (!el.contains(e.target) && !anchor.contains(e.target)) closePopover();
  };
  const onKey = (e) => {
    if (e.key === 'Escape') { e.preventDefault(); closePopover(); anchor.focus(); return; }
    if (opts.onKey) opts.onKey(e);
  };
  const onScroll = (e) => { if (!el.contains(e.target)) closePopover(); };
  document.addEventListener('mousedown', onDocDown, true);
  document.addEventListener('keydown', onKey, true);
  document.addEventListener('scroll', onScroll, true);
  const cleanup = () => {
    document.removeEventListener('mousedown', onDocDown, true);
    document.removeEventListener('keydown', onKey, true);
    document.removeEventListener('scroll', onScroll, true);
  };
  current = { el, anchor, onClose: opts.onClose, cleanup };
}

/** Called after a re-render: close if the anchor was replaced. */
export function closeIfDetached() {
  if (current && !current.anchor.isConnected) closePopover();
}

/** Tiny element builder shared by the popup modules. */
export function h(tag, props, ...children) {
  const el = document.createElement(tag);
  if (props) {
    for (const [k, v] of Object.entries(props)) {
      if (v == null || v === false) continue;
      if (k === 'class') el.className = v;
      else if (k === 'text') el.textContent = v;
      else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2), v);
      else if (k in el && k !== 'list' && typeof v !== 'string') el[k] = v;
      else el.setAttribute(k, v === true ? '' : String(v));
    }
  }
  for (const c of children.flat()) {
    if (c == null || c === false) continue;
    el.appendChild(typeof c === 'string' ? document.createTextNode(c) : c);
  }
  return el;
}

/** Small thumbnail for a list row; a blank box when there is none or it fails to load. */
export function miniThumb(url) {
  if (!url) return h('div', { class: 'mini' });
  const img = h('img', { class: 'mini', src: url, alt: '', referrerpolicy: 'no-referrer' });
  img.addEventListener('error', () => img.replaceWith(h('div', { class: 'mini' })));
  return img;
}
