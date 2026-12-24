import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';

// A Linux system can have no symbol or emoji font, and then a button whose
// only content is such a character shows an empty box. So the popup draws its
// icons as SVG, and a symbol character may stay only as the hidden text of a
// mark() (see popup/icons.js).

class El {
  constructor(tag, ns = null) { Object.assign(this, { tag, ns, attrs: {}, children: [], dataset: {} }); }
  set className(v) { this.attrs.class = v; }
  setAttribute(k, v) { this.attrs[k] = String(v); }
  appendChild(c) { this.children.push(c); return c; }
  append(...cs) { this.children.push(...cs); }
  prepend(c) { this.children.unshift(c); }
}
globalThis.document = {
  createElement: (tag) => new El(tag),
  createElementNS: (ns, tag) => new El(tag, ns),
  createTextNode: (data) => ({ data }),
};
const { icon, mark, fillIcons, ICONS } = await import('../popup/icons.js');
const popup = (name) => readFileSync(new URL('../popup/' + name, import.meta.url), 'utf8');
const SYMBOLS = /[\u2190-\u21FF\u2300-\u27BF\u2900-\u2BFF\u{1F000}-\u{1FAFF}]|&#/u;

test('icon() makes a real SVG element that screen readers skip', () => {
  const svg = icon('trash');
  assert.equal(svg.ns, 'http://www.w3.org/2000/svg');
  assert.equal(svg.tag, 'svg');
  assert.equal(svg.attrs.viewBox, '0 0 24 24');
  assert.equal(svg.attrs['aria-hidden'], 'true');
  assert.deepEqual([svg.children[0].tag, svg.children[0].ns, svg.children[0].attrs.d], ['path', svg.ns, ICONS.trash]);
  assert.throws(() => icon('nope'), /nope/);
});

test('mark() keeps the character as text beside the drawing', () => {
  const m = mark('check', '\u2713', 'ok');
  assert.equal(m.attrs.class, 'mark ok');
  assert.equal(m.children[0].data, '\u2713');
  assert.equal(m.children[1].attrs.class, 'icon icon-check');
});

test('every icon-only button in popup.html names an icon and has a title and aria-label', () => {
  const buttons = popup('popup.html').match(/<button class="icon-btn"[^>]*>.*?<\/button>/g);
  assert.equal(buttons.length, 7);
  for (const b of buttons) {
    const name = /data-icon="([^"]+)"/.exec(b);
    assert.ok(name && ICONS[name[1]], 'no known icon: ' + b);
    assert.match(b, /title="[^"]+"/);
    assert.match(b, /aria-label="[^"]+"/);
    assert.match(b, /><\/button>$/);
  }
});

test('fillIcons() puts the named icon in each element that asks for one', () => {
  const b = new El('button');
  b.dataset.icon = 'folder';
  fillIcons({ querySelectorAll: (sel) => (sel === '[data-icon]' ? [b] : []) });
  assert.equal(b.children[0].attrs.class, 'icon icon-folder');
});

test('no popup file shows a symbol character outside mark()', () => {
  for (const f of readdirSync(new URL('../popup/', import.meta.url))) {
    const code = popup(f).replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|\s)\/\/ .*$/gm, '').replace(/mark\([^)]*\)/g, '');
    const line = code.split('\n').find((l) => SYMBOLS.test(l));
    assert.equal(line, undefined, f + ' shows a symbol character');
  }
});
