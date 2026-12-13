import { test } from 'node:test';
import assert from 'node:assert/strict';
import { probeDash } from '../background/dash-probe.js';

const URL_ = 'https://site.test/v/a.mpd';
const fake = (body, ok = true, status = 200) => async (url, init) => {
  assert.equal(init.credentials, 'omit');
  return { ok, status, text: async () => body };
};
const MPD = `<MPD type="static" mediaPresentationDuration="PT30S"><Period>
  <AdaptationSet mimeType="video/mp4" codecs="avc1.64001f"><SegmentTemplate media="$Number$.m4s" duration="2"/>
    <Representation id="v1" bandwidth="900000" width="640" height="360"/>
    <Representation id="v2" bandwidth="2500000" width="1280" height="720"/></AdaptationSet>
  <AdaptationSet mimeType="audio/mp4" codecs="mp4a.40.2"><SegmentTemplate media="a$Number$.m4s" duration="2"/>
    <Representation id="a1" bandwidth="128000"/></AdaptationSet>
</Period></MPD>`;

test('probeDash: a manifest gives its qualities, length and hosts', async () => {
  const info = await probeDash(URL_, fake(MPD));
  assert.equal(info.ok, true);
  assert.equal(info.kind, 'dash');
  assert.equal(info.duration, 30);
  assert.equal(info.video.length, 2);
  assert.equal(info.audio.length, 1);
  assert.deepEqual(info.hosts, ['site.test']);
  assert.equal(info.live, false);
  assert.equal(info.encrypted, false);
});

test('probeDash: the info carries the piece addresses, so pieces get no FILE cards', async () => {
  const { matchesDashPiece } = await import('../offscreen/mpd-parser.js');
  const info = await probeDash(URL_, fake(MPD));
  assert.equal(matchesDashPiece('https://site.test/v/12.m4s', info.pieces), true);
  assert.equal(matchesDashPiece('https://site.test/v/other.mp4', info.pieces), false);
});

test('probeDash: JSON, HTML, HTTP errors and network errors are {ok:false}', async () => {
  assert.deepEqual(await probeDash(URL_, fake('{"cdns":{}}')), { ok: false });
  assert.deepEqual(await probeDash(URL_, fake('<html><body>nope</body></html>')), { ok: false });
  assert.deepEqual(await probeDash(URL_, fake(MPD, false, 404)), { ok: false });
  assert.deepEqual(await probeDash(URL_, async () => { throw new Error('offline'); }), { ok: false });
});

test('probeDash: a body with no <MPD, or over 10 MB, is {ok:false} without parsing', async () => {
  assert.deepEqual(await probeDash(URL_, fake('<html>' + '</div>'.repeat(100000) + '</html>')), { ok: false });
  assert.deepEqual(await probeDash(URL_, fake(MPD + ' '.repeat(10 * 1024 * 1024))), { ok: false });
});

test('probeDash gives up on a server that never answers', async () => {
  const { probeDash } = await import('../background/dash-probe.js');
  let deadline = false;
  const hang = (url, init) => new Promise((_, reject) => {
    deadline = Boolean(init && init.signal);
    if (deadline) init.signal.addEventListener('abort', () => reject(new Error('aborted')));
    else setTimeout(() => reject(new Error('test: the probe set no deadline')), 200);
  });
  const r = await probeDash('https://d.test/slow.mpd', hang, 30);
  assert.equal(r.ok, false);
  assert.ok(deadline, 'the request had a deadline');
});
