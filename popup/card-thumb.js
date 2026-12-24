/**
 * card-thumb.js — the thumbnail frame of a source card: site thumbnail or
 * video frame, favicon, and the LIVE / duration tag.
 */

import { h } from './popover.js';
import { icon } from './icons.js';
import { formatDuration } from './format.js';

/** Site thumbnails that failed to load this session (shown as the frame instead). */
const brokenThumbs = new Set();

export function thumbEl(source, a) {
  const wrap = h('div', { class: 'thumb', 'aria-hidden': 'true' });
  const site = source.thumbnail && !brokenThumbs.has(source.thumbnail) ? source.thumbnail : null;
  const src = site || source.frame;
  if (src) {
    const img = h('img', { class: 'cover', src, alt: '', referrerpolicy: 'no-referrer' });
    img.addEventListener('error', () => {
      if (site) {
        brokenThumbs.add(site);
        if (source.frame) { img.src = source.frame; return; }
        if (a && a.thumbBroken) a.thumbBroken(source.id); // ask for a frame of the video
      }
      img.remove();
      wrap.prepend(icon('play'));
    });
    wrap.appendChild(img);
  } else {
    wrap.appendChild(icon('play'));
  }
  if (source.favicon) {
    const ico = h('img', { class: 'site', src: source.favicon, alt: '' });
    ico.addEventListener('error', () => ico.remove());
    wrap.appendChild(ico);
  }
  if (source.live) wrap.appendChild(h('span', { class: 'dur live', text: 'LIVE' }));
  else {
    const dur = formatDuration(source.duration);
    if (dur) wrap.appendChild(h('span', { class: 'dur', text: dur }));
  }
  return wrap;
}
