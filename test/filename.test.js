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
