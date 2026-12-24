import { test } from 'node:test';
import assert from 'node:assert/strict';
import { sanitizeFilename, sanitizeFolder, joinDownloadPath } from '../background/filename-core.js';

test('sanitizeFilename: forbidden chars, dots, trailing dot/space, reserved names', () => {
  assert.equal(sanitizeFilename('a<b>:c"d/e\\f|g?h*i'), 'a_b__c_d_e_f_g_h_i');
  assert.equal(sanitizeFilename('../../etc'), '____etc');
  assert.equal(sanitizeFilename('title. . '), 'title');
  assert.equal(sanitizeFilename('CON'), '_CON');
  assert.equal(sanitizeFilename('nul.mp4'), '_nul.mp4');
  assert.equal(sanitizeFilename(''), 'video');
  assert.equal(sanitizeFilename('x'.repeat(150)).length, 100);
});

test('sanitizeFolder: drops traversal, normalises separators', () => {
  assert.equal(sanitizeFolder('Videos\\Clips'), 'Videos/Clips');
  assert.equal(sanitizeFolder('../a/./b//'), 'a/b');
  assert.equal(sanitizeFolder('  '), '');
  assert.equal(joinDownloadPath('', 'a.mp4'), 'a.mp4');
  assert.equal(joinDownloadPath('My:Vids', 'a.mp4'), 'My_Vids/a.mp4');
});

test('long titles keep their extension through the whole naming pipeline', async () => {
  const { effectiveFilename } = await import('../background/sources.js');
  const title = 'Rule 34 - 2025 2d 2d animation ada wong animated ashen one baiken bleach blowjob boku no hero academia and a lot more tags';
  const source = { kind: 'file', title, customName: null };
  const name = joinDownloadPath('', effectiveFilename(source, { container: 'MP4' }, 'av'));
  assert.match(name, /\.mp4$/);
  assert.ok(name.length <= 100, 'length ' + name.length);
  assert.match(joinDownloadPath('Videos', effectiveFilename({ ...source, kind: 'hls' }, null, 'av')), /^Videos\/.+\.mp4$/);
  assert.match(joinDownloadPath('', effectiveFilename(source, { container: 'MP4' }, 'audio')), /\.m4a$/);
});

test('sanitizeFilename truncates the stem, never the extension, and never splits an emoji', () => {
  const long = 'x'.repeat(150) + '.webm';
  const out = sanitizeFilename(long);
  assert.equal(out.length, 100);
  assert.match(out, /^x+\.webm$/);
  const emoji = 'a'.repeat(98) + '😏😏 tail.mp4';
  const e = sanitizeFilename(emoji);
  assert.match(e, /\.mp4$/);
  assert.ok(!/[\ud800-\udbff](?![\udc00-\udfff])|(^|[^\ud800-\udbff])[\udc00-\udfff]/.test(e), 'no lone surrogate');
  // A dot inside a title is not an extension to protect.
  assert.equal(sanitizeFilename('Mr. Smith goes to Washington'), 'Mr. Smith goes to Washington');
});

// ---- the byte limit -----------------------------------------------------------

const HINDI = 'दिल्ली की सर्दियों में सड़क किनारे मिलने वाले सबसे स्वादिष्ट खाने की पूरी सूची और उनकी कहानियाँ हमारे साथ देखिए';
/** One person of a family emoji and the joiner that ties them, spelled out: invisible characters read badly in source. */
const ZWJ = '\u200d';
const FAMILY = ['👨', '👩', '👧', '👦'].join(ZWJ);
const graphemes = (s) => [...new Intl.Segmenter('en', { granularity: 'grapheme' }).segment(s)].map((g) => g.segment);

test('a long title in any script fits in 255 bytes, with every suffix the browser adds', async () => {
  const { effectiveFilename } = await import('../background/sources.js');
  const { partFilename } = await import('../background/downloads.js');
  for (const title of ['a'.repeat(200), 'Я'.repeat(200), '日'.repeat(120), '🔥'.repeat(120), HINDI, 'é'.repeat(200)]) {
    for (const kind of ['file', 'hls']) {
      const name = joinDownloadPath('', effectiveFilename({ kind, title, customName: null }, { container: 'MP4' }, 'av'));
      const longest = partFilename(name, 99, false).replace(/\.mp4$/, ' (99).mp4.crdownload');
      assert.match(name, /\.mp4$/);
      assert.ok(Buffer.byteLength(longest) <= 255, Buffer.byteLength(longest) + ' bytes: ' + longest);
      assert.ok(Array.from(name).length <= 100);
    }
  }
});

test('shortening drops whole letters and emoji, never a part of one', () => {
  // Letters of several code points each, shifted so the limit falls at every place inside one.
  for (const unit of ['👍🏽', '🇫🇷', 'e\u0301\u0323', 'नि', '❤️']) {
    for (let shift = 0; shift < 30; shift++) {
      const title = 'x'.repeat(shift) + unit.repeat(120);
      const stem = sanitizeFilename(title + '.mp4').slice(0, -'.mp4'.length);
      assert.ok(stem.length > 30, 'most of the title is kept');
      assert.deepEqual(graphemes(stem), graphemes(title).slice(0, graphemes(stem).length), unit + ' after ' + shift);
    }
  }
});

test('one letter longer than the whole limit is still cut to fit', () => {
  const out = sanitizeFilename('e' + '\u0301'.repeat(400) + '.mp4');
  assert.match(out, /^e\u0301+\.mp4$/);
  assert.ok(Buffer.byteLength(out) <= 200);
});

test('cleaning a folder path limits each part on its own', () => {
  const parts = sanitizeFolder('日'.repeat(120) + '/' + '日'.repeat(120)).split('/');
  assert.equal(parts.length, 2);
  for (const p of parts) assert.ok(Buffer.byteLength(p) <= 200 && Buffer.byteLength(p) > 190);
});
