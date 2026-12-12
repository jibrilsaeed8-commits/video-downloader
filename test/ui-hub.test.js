import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import { createHub, DEBOUNCE_MS } from '../background/ui-hub.js';

const flush = () => new Promise((r) => setImmediate(r));

function fakePort() {
  const sent = [];
  const listeners = [];
  return {
    sent,
    dead: false,
    postMessage(m) { if (this.dead) throw new Error('disconnected'); sent.push(m); },
    onDisconnect: { addListener: (fn) => listeners.push(fn) },
    disconnect() { this.dead = true; listeners.forEach((fn) => fn()); },
  };
}

function setup() {
  let calls = 0;
  const hub = createHub({
    getTabState: async (tabId) => { calls++; return { sources: [{ id: 'src-' + tabId }], hiddenCount: tabId }; },
    listJobs: async () => [{ id: 'j1', state: 'running' }],
  });
  return { hub, calls: () => calls };
}

test('debounce is 150 ms', () => { assert.equal(DEBOUNCE_MS, 150); });

test('subscribe sends one snapshot with tab sources and all jobs', async () => {
  const { hub } = setup();
  const p = fakePort();
  await hub.subscribe(p, 7);
  assert.equal(p.sent.length, 1);
  assert.deepEqual(p.sent[0], { type: 'snapshot', sources: [{ id: 'src-7' }], hiddenCount: 7, jobs: [{ id: 'j1', state: 'running' }] });
});

test('rapid tabChanged → one sourcesChanged after 150 ms, only to that tab', async () => {
  mock.timers.enable({ apis: ['setTimeout'] });
  try {
    const { hub } = setup();
    const a = fakePort(); const b = fakePort();
    await hub.subscribe(a, 1); await hub.subscribe(b, 2);
    hub.tabChanged(1); hub.tabChanged(1); hub.tabChanged(1);
    mock.timers.tick(149); await flush();
    assert.equal(a.sent.length, 1);
    mock.timers.tick(1); await flush();
    assert.equal(a.sent.length, 2);
    assert.deepEqual(a.sent[1], { type: 'sourcesChanged', sources: [{ id: 'src-1' }], hiddenCount: 1 });
    assert.equal(b.sent.length, 1, 'other tab untouched');
  } finally { mock.timers.reset(); }
});

test('jobChanged goes to every port regardless of tab', async () => {
  const { hub } = setup();
  const a = fakePort(); const b = fakePort();
  await hub.subscribe(a, 1); await hub.subscribe(b, 2);
  hub.jobChanged({ id: 'j9', state: 'done' });
  assert.deepEqual(a.sent.at(-1), { type: 'jobChanged', job: { id: 'j9', state: 'done' } });
  assert.deepEqual(b.sent.at(-1), { type: 'jobChanged', job: { id: 'j9', state: 'done' } });
});

test('settings change pushes sourcesChanged to every subscribed tab', async () => {
  mock.timers.enable({ apis: ['setTimeout'] });
  try {
    const { hub } = setup();
    const a = fakePort(); const b = fakePort();
    await hub.subscribe(a, 1); await hub.subscribe(b, 2);
    hub.settingsChanged();
    mock.timers.tick(150); await flush();
    assert.equal(a.sent.at(-1).type, 'sourcesChanged');
    assert.equal(b.sent.at(-1).type, 'sourcesChanged');
  } finally { mock.timers.reset(); }
});

test('disconnected port is dropped without throwing', async () => {
  const { hub } = setup();
  const a = fakePort(); const b = fakePort();
  await hub.subscribe(a, 1); await hub.subscribe(b, 1);
  a.disconnect();
  assert.doesNotThrow(() => hub.jobChanged({ id: 'x' }));
  assert.equal(b.sent.at(-1).job.id, 'x');
  // A port that died without firing onDisconnect is also dropped on send failure.
  b.dead = true;
  assert.doesNotThrow(() => hub.jobChanged({ id: 'y' }));
  assert.equal(hub.portCount(), 0);
});

test('jobChanged during subscribe arrives after the snapshot, never before', async () => {
  let release;
  const gate = new Promise((r) => { release = r; });
  const hub = createHub({
    getTabState: async () => ({ sources: [], hiddenCount: 0 }),
    listJobs: async () => { await gate; return [{ id: 'j1', state: 'running' }]; },
  });
  const p = fakePort();
  const sub = hub.subscribe(p, 1);
  hub.jobChanged({ id: 'j1', state: 'done' }); // finishes while the snapshot is being read
  release();
  await sub;
  assert.deepEqual(p.sent.map((m) => m.type + (m.job ? ':' + m.job.state : '')), ['snapshot', 'jobChanged:done']);
});
