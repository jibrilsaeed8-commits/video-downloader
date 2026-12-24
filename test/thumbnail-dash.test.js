import { test } from 'node:test';
import assert from 'node:assert/strict';
import { dashParts } from '../offscreen/thumbnail.js';

const MPD = `<?xml version="1.0"?>
<MPD xmlns="urn:mpeg:dash:schema:mpd:2011" type="static" mediaPresentationDuration="PT10S">
 <Period><AdaptationSet mimeType="video/mp4">
  <Representation id="v1" bandwidth="1000" width="640" height="360">
   <BaseURL>video.mp4</BaseURL>
   <SegmentBase indexRange="0-10"/>
  </Representation>
 </AdaptationSet></Period>
</MPD>`;

function bodyOf(chunks) {
  let i = 0;
  return { getReader: () => ({ read: async () => (i < chunks.length ? { done: false, value: chunks[i++] } : { done: true }), cancel: async () => {} }) };
}

test('dashParts: a one-file quality hands Blob-ready parts whose bytes are the prefix read', async () => {
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url) => {
    if (String(url).endsWith('.mpd')) return { ok: true, text: async () => MPD };
    return { ok: true, status: 206, headers: new Headers(), body: bodyOf([Uint8Array.from([65, 66]), Uint8Array.from([67])]) };
  };
  try {
    const parts = await dashParts('https://x.test/a.mpd', '0/0/0', new AbortController().signal);
    assert.ok(Array.isArray(parts), 'parts is an array of chunks');
    assert.ok(parts.every((p) => p instanceof Uint8Array));
    const blob = new Blob(parts);
    assert.equal(blob.size, 3); // a bare Uint8Array would stringify each byte (size 6)
    assert.deepEqual([...new Uint8Array(await blob.arrayBuffer())], [65, 66, 67]);
  } finally {
    globalThis.fetch = realFetch;
  }
});
