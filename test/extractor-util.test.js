import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

// content/extractor-util.js is a classic content script: load it into a sandbox.
function load() {
  const sent = [];
  const box = {
    location: { href: 'https://page.test/watch' },
    document: { title: 'Page title' },
    chrome: { runtime: { sendMessage: (m) => sent.push(m) } },
  };
  box.globalThis = box;
  vm.runInNewContext(fs.readFileSync(new URL('../content/extractor-util.js', import.meta.url), 'utf8'), box);
  return { util: box.vdlExtractor, sent, box };
}

test('sendEntry fills defaults, takes the site name and copies only the card fields', () => {
  const { util, sent } = load();
  util.sendEntry({ url: 'https://cdn.test/v.mp4', videoId: 'abc', height: 720, ciphered: true, junk: 1 }, 'vimeo');
  assert.deepEqual(JSON.parse(JSON.stringify(sent)), [{
    type: 'addCapture',
    entry: {
      url: 'https://cdn.test/v.mp4', kind: 'progressive', contentType: null, contentLength: null,
      pageUrl: 'https://page.test/watch', pageTitle: 'Page title', source: 'vimeo', extractor: true,
      videoId: 'abc', height: 720, ciphered: true,
    },
  }]);
  util.sendEntry({ url: 'u', source: 'youtube', note: 'n', pageTitle: 'T' }, 'vimeo');
  assert.equal(sent[1].entry.source, 'youtube');
  assert.equal(sent[1].entry.note, 'n');
  assert.equal(sent[1].entry.pageTitle, 'T');
});

test('sendEntry swallows a reloaded extension', () => {
  const { util, box } = load();
  box.chrome.runtime.sendMessage = () => { throw new Error('Extension context invalidated.'); };
  assert.doesNotThrow(() => util.sendEntry({ url: 'u' }, 'youtube'));
});

test('extractBalancedJson reads one object, braces inside strings do not count', () => {
  const { util } = load();
  const text = 'var x = {"a":"}{","b":{"c":"\\"}"}}; var y = 1;';
  assert.equal(util.extractBalancedJson(text, text.indexOf('{')), '{"a":"}{","b":{"c":"\\"}"}}');
  assert.equal(util.extractBalancedJson('{"open":1', 0), null);
  assert.equal(util.extractBalancedJson('abc', 0), null);
});

test('parseJsonLoose returns null instead of throwing', () => {
  const { util } = load();
  assert.equal(util.parseJsonLoose('{"a":1}').a, 1);
  assert.equal(util.parseJsonLoose('{nope'), null);
  assert.equal(util.parseJsonLoose(''), null);
  assert.equal(util.parseJsonLoose(null), null);
});

test('the manifest lists it before each extractor, and not in the generic entry', () => {
  const manifest = JSON.parse(fs.readFileSync(new URL('../manifest.json', import.meta.url), 'utf8'));
  const entry = (file) => manifest.content_scripts.find((c) => (c.js || []).includes(file));
  for (const site of ['content/youtube.js', 'content/vimeo.js']) {
    assert.deepEqual(entry(site).js, ['content/extractor-util.js', site]);
  }
  assert.equal(entry('content/extractor-util.js') === entry('content/content.js'), false);
});
