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

// ---- characters the browsers refuse ---------------------------------------------

test('invisible characters are removed: both browsers refuse a name that has one', () => {
  assert.equal(sanitizeFilename('Family ' + FAMILY + ' vlog.mp4'), 'Family 👨👩👧👦 vlog.mp4');
  assert.equal(sanitizeFilename('می\u200cخواهم'), 'میخواهم');
  assert.equal(sanitizeFilename('\u200f\u200eabc\u202c'), 'abc');
  assert.equal(sanitizeFilename('a\u200bb\u00adc\ufeffd\u2060e'), 'abcde');
  assert.equal(sanitizeFilename('a\u0007b\u0091c\u007fd'), 'abcd');
});

test('line breaks, tabs and wide spaces become one space, not nothing', () => {
  assert.equal(sanitizeFilename('Part\none\r\n\ttwo\u0085three\u3000four\u00a0five\u2028six'), 'Part one two three four five six');
  assert.equal(sanitizeFilename('a \u200b b'), 'a b', 'spaces around a removed character are joined');
});

test('noncharacters and half emoji become _', () => {
  assert.equal(sanitizeFilename('a\ufdd0b\uffffc\u{1fffe}d'), 'a_b_c_d');
  assert.equal(sanitizeFilename('a\ud83db'), 'a_b');
  assert.equal(sanitizeFilename('a\udd25b'), 'a_b');
});

test('what a removed character was hiding is still cleaned', () => {
  assert.equal(sanitizeFilename('title.\u200b \u200e'), 'title');
  assert.equal(sanitizeFilename('co\u200bn'), '_con');
  assert.equal(sanitizeFilename('a.\u200d.b'), 'a_b');
  assert.equal(sanitizeFilename('\u200b\u200d'), 'video');
  assert.equal(sanitizeFolder('\u200b/a'), 'a');
});

test('a title that starts with a dot keeps the dot behind a _, and ~ goes from both ends', () => {
  assert.equal(sanitizeFilename('.NET Conf 2025 Keynote.mp4'), '_.NET Conf 2025 Keynote.mp4');
  assert.equal(sanitizeFilename('.NET'), '_.NET');
  assert.equal(sanitizeFilename('\u200e .5 Past Midnight'), '_.5 Past Midnight');
  assert.equal(sanitizeFilename('~chill~'), 'chill');
  assert.equal(sanitizeFilename('~ . ~chill ~.'), 'chill');
  assert.equal(sanitizeFilename('...And Justice'), '_And Justice');
  assert.equal(sanitizeFilename('.'), 'video');
  assert.equal(sanitizeFilename('~'), 'video');
  assert.equal(sanitizeFilename('~con~'), '_con');
});

test('a subfolder typed the Linux way loses its leading dot or ~', () => {
  assert.equal(sanitizeFolder('.videos'), 'videos');
  assert.equal(sanitizeFolder('~/Videos'), 'Videos');
  assert.equal(sanitizeFolder('~/.local/~clips~/x'), 'local/clips/x');
  assert.equal(sanitizeFolder('~'), '');
  assert.equal(sanitizeFolder('./...'), '');
  assert.equal(joinDownloadPath('~/.videos', '.NET Conf.mp4'), 'videos/_.NET Conf.mp4');
});

test('shortening never leaves a reserved device name', () => {
  assert.equal(sanitizeFilename('con' + ' ~'.repeat(100) + 'x.mp4'), '_con.mp4');
  assert.equal(sanitizeFilename('clock$.mp4'), '_clock$.mp4');
});

test('cleaning a clean name changes nothing, whatever it was made from', () => {
  // A small fixed generator, so a failure can be repeated.
  let seed = 1;
  const next = (n) => { seed = (seed * 48271) % 2147483647; return seed % n; };
  const bits = ['.', '~', ' ', '_', 'con', 'nul.', '.mp4', '.x', 'a', 'Я', '日', '🔥', FAMILY, ZWJ, '\u200c', '\u0301', 'नि', '🇫🇷',
    '\n', '\ufdd0', '\ud83d', '\udd25', '/', '\\', ':', '\u0085', '\ufeff', 'x'.repeat(40), '日'.repeat(30), '.'.repeat(3)];
  for (let i = 0; i < 20000; i++) {
    const raw = Array.from({ length: next(14) }, () => bits[next(bits.length)]).join('');
    const name = sanitizeFilename(raw);
    const shown = JSON.stringify(raw) + ' → ' + JSON.stringify(name);
    assert.equal(sanitizeFilename(name), name, 'not stable: ' + shown);
    assert.ok(Array.from(name).length <= 100 && Buffer.byteLength(name) <= 200, 'too long: ' + shown);
    assert.doesNotMatch(name, /^[.~\s]|[.~\s]$|[\p{Cc}\p{Cf}\p{Cs}]|^$|^(con|nul)(\.|$)/iu, 'refused: ' + shown);
    const folder = sanitizeFolder(raw);
    assert.equal(sanitizeFolder(folder), folder, 'folder not stable: ' + JSON.stringify(raw));
  }
});

test('a hostile title cannot freeze the clean-up', () => {
  const t0 = performance.now();
  const name = sanitizeFilename('a' + ' ~'.repeat(100000) + 'x.mp4');
  sanitizeFolder('a' + ' ~'.repeat(100000) + 'x');
  assert.ok(performance.now() - t0 < 1000, 'took ' + Math.round(performance.now() - t0) + ' ms');
  assert.equal(name, 'a.mp4');
});
