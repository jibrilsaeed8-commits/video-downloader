import { test } from 'node:test';
import assert from 'node:assert/strict';
import { refererOf, refererRule, createRefererRules, MAX_RULES } from '../background/referer.js';

test('refererOf: page origin + "/" for http(s) pages, else null', () => {
  assert.equal(refererOf('https://www.example.com/watch?v=1#t'), 'https://www.example.com/');
  assert.equal(refererOf('http://127.0.0.1:8765/a/b.html'), 'http://127.0.0.1:8765/');
  assert.equal(refererOf('chrome://newtab/'), null);
  assert.equal(refererOf(null), null);
  assert.equal(refererOf('not a url'), null);
});

test('refererRule: sets Referer only on the extension\'s own non-tab requests to that host', () => {
  assert.deepEqual(refererRule(7, 'cdn.example.net', 'https://www.example.com/', 'extid'), {
    id: 7,
    priority: 1,
    action: { type: 'modifyHeaders', requestHeaders: [{ header: 'referer', operation: 'set', value: 'https://www.example.com/' }] },
    // Not a web page's own service worker: only requests this extension starts.
    condition: { requestDomains: ['cdn.example.net'], tabIds: [-1], initiatorDomains: ['extid'] },
  });
});

function fakeDnr() {
  let rules = [];
  const calls = [];
  return {
    calls,
    rules: () => rules,
    api: {
      async getSessionRules() { return structuredClone(rules); },
      async updateSessionRules({ removeRuleIds = [], addRules = [] }) {
        calls.push({ removeRuleIds, addRules: addRules.map((r) => r.id) });
        rules = rules.filter((r) => !removeRuleIds.includes(r.id)).concat(structuredClone(addRules));
      },
    },
  };
}

test('ensure: one rule per media host, updated when the page changes, no-op when unchanged', async () => {
  const dnr = fakeDnr();
  const refs = createRefererRules(dnr.api);
  await refs.ensure('https://cdn.example.net/a/master.m3u8?h=1', 'https://www.example.com/v/1');
  await refs.ensure('https://cdn.example.net/b/master.m3u8?h=2', 'https://www.example.com/v/2');
  assert.equal(dnr.calls.length, 1, 'same host + same referer → no second update');
  await refs.ensure('https://cdn.example.net/c.mp4', 'https://other.example.org/x');
  assert.equal(dnr.rules().length, 1);
  assert.equal(dnr.rules()[0].action.requestHeaders[0].value, 'https://other.example.org/');
  await refs.ensure('https://media.example.org/d.mp4', 'https://other.example.org/x');
  assert.deepEqual(dnr.rules().map((r) => r.condition.requestDomains[0]).sort(), ['cdn.example.net', 'media.example.org']);
  assert.equal(new Set(dnr.rules().map((r) => r.id)).size, 2, 'rule ids are unique');
});

test('ensure: skips non-http pages and non-http media, never throws', async () => {
  const dnr = fakeDnr();
  const refs = createRefererRules(dnr.api);
  await refs.ensure('https://cdn.example.net/a.m3u8', null);
  await refs.ensure('blob:https://x/1', 'https://www.example.com/');
  await refs.ensure('https://cdn.example.net/a.m3u8', 'chrome-extension://abc/popup.html');
  assert.equal(dnr.calls.length, 0);
  const broken = createRefererRules({ getSessionRules: async () => { throw new Error('no dnr'); }, updateSessionRules: async () => {} });
  await broken.ensure('https://cdn.example.net/a.m3u8', 'https://www.example.com/');
});

test('ensure: concurrent calls for new hosts get distinct ids', async () => {
  const dnr = fakeDnr();
  const refs = createRefererRules(dnr.api);
  await Promise.all(['a', 'b', 'c'].map((h) => refs.ensure(`https://${h}.cdn.test/x.m3u8`, 'https://site.test/')));
  assert.deepEqual(dnr.rules().map((r) => r.id).sort(), [1, 2, 3]);
});

test('ensure: keeps at most MAX_RULES, dropping the oldest', async () => {
  const dnr = fakeDnr();
  const refs = createRefererRules(dnr.api);
  for (let i = 0; i < MAX_RULES + 5; i++) await refs.ensure(`https://h${i}.cdn.test/x.mp4`, 'https://site.test/');
  assert.equal(dnr.rules().length, MAX_RULES);
  assert.ok(!dnr.rules().some((r) => r.condition.requestDomains[0] === 'h0.cdn.test'));
  assert.ok(dnr.rules().some((r) => r.condition.requestDomains[0] === `h${MAX_RULES + 4}.cdn.test`));
});

test('ensure: a host a running download uses keeps its Referer until the download ends', async () => {
  const dnr = fakeDnr();
  const busy = new Set();
  const refs = createRefererRules(dnr.api, { isBusy: async (host) => busy.has(host) });
  await refs.ensure('https://cdn.example.net/a.m3u8', 'https://site-a.example/v');
  busy.add('cdn.example.net');
  // Another tab captures the same CDN for another site mid-download: no switch.
  await refs.ensure('https://cdn.example.net/b.m3u8', 'https://site-b.example/v');
  assert.equal(dnr.rules()[0].action.requestHeaders[0].value, 'https://site-a.example/');
  busy.clear();
  await refs.ensure('https://cdn.example.net/b.m3u8', 'https://site-b.example/v');
  assert.equal(dnr.rules()[0].action.requestHeaders[0].value, 'https://site-b.example/');
});

test('refererRule: the initiator is the extension\'s own URL host (Firefox: the moz-extension UUID, not the add-on id)', () => {
  const saved = globalThis.chrome;
  globalThis.chrome = {
    runtime: { id: 'video-downloader@extension', getURL: (p) => 'moz-extension://1111-2222/' + p },
  };
  try {
    assert.deepEqual(refererRule(3, 'cdn.example.net', 'https://a.example/').condition.initiatorDomains, ['1111-2222']);
  } finally {
    globalThis.chrome = saved;
  }
});
