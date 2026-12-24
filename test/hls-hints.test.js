import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

// content/hls-hints.js is a classic content script: load it into a sandbox.
const box = {};
box.globalThis = box;
vm.runInNewContext(fs.readFileSync(new URL('../content/hls-hints.js', import.meta.url), 'utf8'), box);
const find = box.vdlFindM3u8Urls;

test('finds escaped JSON and plain playlist URLs, query kept, deduped', () => {
  const text = 'var fv = {"mediaDefinitions":[{"videoUrl":"https:\\/\\/cdn.test\\/1080P\\/master.m3u8?ttl=1\\u0026hash=a"},' +
    '{"videoUrl":"https:\\/\\/cdn.test\\/720P\\/master.m3u8?ttl=1\\u0026hash=b"}]};' +
    ' setHLS("https://cdn.test/720P/master.m3u8?ttl=1&amp;hash=b"); x = "https://cdn.test/a.mp4";';
  assert.deepEqual([...find(text)], [
    'https://cdn.test/1080P/master.m3u8?ttl=1&hash=a',
    'https://cdn.test/720P/master.m3u8?ttl=1&hash=b',
  ]);
});

test('relative and protocol-relative playlists are ignored', () => {
  assert.deepEqual([...find('a="/hls/master.m3u8"; b="//cdn.test/x.m3u8"; c="master.m3u8"')], []);
});

test('at most 20 URLs; text past the scan cap is not read', () => {
  const many = Array.from({ length: 30 }, (_, i) => `"https://cdn.test/${i}.m3u8"`).join(',');
  assert.equal(find(many).length, 20);
  assert.equal(find(many, 5).length, 5);
  const late = 'x'.repeat(2_000_001) + '"https://cdn.test/late.m3u8"';
  assert.deepEqual([...find(late)], []);
});

test('a URL that only contains .m3u8 mid-path is not a playlist', () => {
  assert.deepEqual([...find('"https://cdn.test/a.m3u8x/b.mp4" "https://cdn.test/list.m3u8.html"')], []);
});

test('a long unquoted run of URLs with no playlist is scanned in linear time', () => {
  const text = 'https://a.b/'.repeat(35_000) + ' "https://cdn.test/x.m3u8"'; // ~420 KB run, no separators
  const t0 = Date.now();
  const found = [...find(text)];
  const ms = Date.now() - t0;
  assert.deepEqual(found, ['https://cdn.test/x.m3u8']);
  assert.ok(ms < 500, 'scan took ' + ms + ' ms');
});

test('in a run of joined URLs, the playlist starts at its own scheme', () => {
  assert.deepEqual([...find('"https://a.test/x.mp4,https://b.test/y.m3u8"')], ['https://b.test/y.m3u8']);
});

test('scanScripts reads only inline scripts that mention a playlist', () => {
  const scripts = [
    { textContent: 'var a = 1;' },
    { textContent: 'var v = "https:\\/\\/cdn.test\\/a\\/master.m3u8?t=1";' },
  ];
  const sandbox = { document: { querySelectorAll: (sel) => (sel === 'script:not([src])' ? scripts : []) } };
  sandbox.globalThis = sandbox;
  vm.runInNewContext(fs.readFileSync(new URL('../content/hls-hints.js', import.meta.url), 'utf8'), sandbox);
  assert.deepEqual([...sandbox.vdlScanScripts()], ['https://cdn.test/a/master.m3u8?t=1']);
  scripts.length = 0;
  assert.deepEqual([...sandbox.vdlScanScripts()], []);
});
