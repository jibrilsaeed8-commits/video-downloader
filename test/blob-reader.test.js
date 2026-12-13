import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readIntoBlob } from '../offscreen/blob-reader.js';

/** A reader that hands out `n` chunks of `size` bytes, counting reads and cancels. */
function fakeReader(n, size) {
  const stats = { reads: 0, cancelled: false };
  return {
    stats,
    reader: {
      async read() {
        if (stats.reads >= n) return { done: true };
        stats.reads++;
        return { done: false, value: new Uint8Array(size).fill(stats.reads % 256) };
      },
      async cancel() { stats.cancelled = true; },
    },
  };
}

test('readIntoBlob: the whole body, in order, folded into a Blob as it goes', async () => {
  const { reader } = fakeReader(10, 1000);
  const seen = [];
  const blob = await readIntoBlob(reader, { flushBytes: 2500, onBytes: (n) => seen.push(n) });
  assert.equal(blob.size, 10000);
  const bytes = new Uint8Array(await blob.arrayBuffer());
  assert.equal(bytes[0], 1);
  assert.equal(bytes[9999], 10);
  assert.equal(seen[seen.length - 1], 10000);
});

test('readIntoBlob: stops as soon as the body passes maxBytes, not after reading it all', async () => {
  const { reader, stats } = fakeReader(1000, 1000);
  await assert.rejects(readIntoBlob(reader, { maxBytes: 5000 }), /too big/);
  assert.ok(stats.reads <= 6, 'read ' + stats.reads + ' chunks');
  assert.equal(stats.cancelled, true);
});
