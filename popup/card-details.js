/**
 * card-details.js — the details list under a card (format, bitrate, size,
 * site, address).
 */

import { h } from './popover.js';
import { optionLabel, sizeLabel, optionUrl } from './format.js';

export const BADGES = { fmt: 'FMT', hls: 'HLS', file: 'FILE', dash: 'DASH' };

export function detailsEl(source, option, a) {
  const rows = [
    ['Type', BADGES[source.kind] + (option && option.group === 'video' ? ' · video only' : option && option.group === 'audio' ? ' · audio only' : '')],
    ['Format', option ? optionLabel(option) : '—'],
    ['Bitrate', option && option.bitrateKbps ? option.bitrateKbps + ' kbps' : '—'],
    ['Size', option ? sizeLabel(option) || 'unknown' : '—'],
    ['Site', source.site || '—'],
  ];
  const url = optionUrl(source, option);
  const dl = h('dl', { class: 'details' });
  for (const [k, v] of rows) dl.append(h('dt', { text: k }), h('dd', { text: v, title: v }));
  if (url) {
    dl.appendChild(h('div', { class: 'url-row' },
      h('code', { text: url, title: url }),
      h('button', { class: 'link-btn', text: 'Copy', onclick: () => a.copy(url) })));
  }
  return dl;
}
