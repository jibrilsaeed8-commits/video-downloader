import { test } from 'node:test';
import assert from 'node:assert/strict';
import { abortError, isAbort, throwIfAborted, failureOf } from '../offscreen/abort.js';

test('abortError is an AbortError whose message is "cancelled"', () => {
  const e = abortError();
  assert.ok(e instanceof Error);
  assert.equal(e.name, 'AbortError');
  assert.equal(e.message, 'cancelled');
});

test('isAbort accepts a named AbortError or the "cancelled" message, nothing else', () => {
  assert.equal(isAbort(abortError()), true);
  assert.equal(isAbort(Object.assign(new Error('aborted'), { name: 'AbortError' })), true);
  assert.equal(isAbort(new Error('cancelled')), true);
  assert.equal(isAbort(new Error('boom')), false);
  assert.equal(isAbort(null), false);
  assert.equal(isAbort(undefined), false);
});

test('throwIfAborted throws abortError only for an aborted signal', () => {
  const ctrl = new AbortController();
  assert.doesNotThrow(() => throwIfAborted(ctrl.signal));
  assert.doesNotThrow(() => throwIfAborted(undefined));
  ctrl.abort();
  assert.throws(() => throwIfAborted(ctrl.signal), (e) => isAbort(e) && e.name === 'AbortError');
});

test('failureOf maps a rejection to the hls.finished failure fields', () => {
  const live = new AbortController();
  assert.deepEqual(failureOf(new Error('boom'), live.signal), { ok: false, cancelled: false, error: 'boom' });
  assert.deepEqual(failureOf('plain text', live.signal), { ok: false, cancelled: false, error: 'plain text' });
  assert.deepEqual(failureOf(undefined, live.signal), { ok: false, cancelled: false, error: 'undefined' });
  assert.deepEqual(failureOf(abortError(), live.signal), { ok: false, cancelled: true, error: 'Cancelled' });
  live.abort();
  assert.deepEqual(failureOf(new Error('late failure'), live.signal), { ok: false, cancelled: true, error: 'Cancelled' });
});
