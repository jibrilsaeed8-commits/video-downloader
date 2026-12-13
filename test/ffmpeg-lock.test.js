import { test } from 'node:test';
import assert from 'node:assert/strict';
import { withFfmpeg } from '../offscreen/ffmpeg-lock.js';

const tick = () => new Promise((r) => setTimeout(r, 0));

test('holders run one at a time, in order', async () => {
  const log = [];
  let release;
  const first = withFfmpeg(async () => { log.push('a+'); await new Promise((r) => { release = r; }); log.push('a-'); return 1; });
  const second = withFfmpeg(async () => { log.push('b+'); return 2; });
  await tick(); await tick();
  assert.deepEqual(log, ['a+']);
  release();
  assert.equal(await first, 1);
  assert.equal(await second, 2);
  assert.deepEqual(log, ['a+', 'a-', 'b+']);
});

test('a throwing holder rejects its caller and releases the lock', async () => {
  await assert.rejects(withFfmpeg(async () => { throw new Error('boom'); }), /boom/);
  assert.equal(await withFfmpeg(async () => 'next'), 'next');
});
