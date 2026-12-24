import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { grabFrame } from '../offscreen/thumbnail.js';
import { box, join, filled, mvhd, trak } from './helpers/mp4.js';

const KB = 1024;
const ftyp = box('ftyp', filled(12, 1));
const index = (extra = 0) => box('moov', join(mvhd(1000, 30_000), trak('vide', 1280, 720), box('udta', filled(extra, 0))));
const FACTS = { duration: 30, width: 1280, height: 720, hasAudio: false };

/** The file the stubbed server has, whether it answers Range, and what was asked of it. */
let file;
let ranges;
let asked;
/** ffmpeg.wasm stand-in: each run's arguments, and whether the run writes a picture. */
let runs;
let writes;

const saved = {};
beforeEach(() => {
  for (const k of ['fetch', 'document', 'window', 'chrome', 'FileReader']) saved[k] = globalThis[k];
  ranges = true;
  asked = [];
  runs = [];
  globalThis.fetch = async (url, init = {}) => {
    if (String(url).startsWith('chrome-extension:')) return { ok: false };
    const [, from, to] = /^bytes=(\d+)-(\d+)$/.exec(init.headers.Range);
    asked.push([Number(from), Number(to)]);
    if (!ranges) return new Response(file, { status: 200 });
    return new Response(file.subarray(Number(from), Number(to) + 1), {
      status: 206, headers: { 'content-range': `bytes ${from}-${Math.min(Number(to), file.length - 1)}/${file.length}` },
    });
  };
  // A browser without the codec: every <video> ends in an error.
  globalThis.document = {
    createElement() {
      return new (class extends EventTarget {
        set src(_) { setTimeout(() => this.dispatchEvent(new Event('error')), 0); }
        removeAttribute() {}
        load() {}
      })();
    },
  };
  const disk = new Map();
  globalThis.chrome = { runtime: { getURL: (p) => 'chrome-extension://x/' + p } };
  globalThis.window = {
    FFmpegWASM: {
      FFmpeg: class {
        async load() {}
        async writeFile(name, data) { disk.set(name, data); }
        async readFile(name) { if (!disk.has(name)) throw new Error('no such file'); return disk.get(name); }
        async deleteFile(name) { disk.delete(name); }
        async exec(args) {
          runs.push(args);
          const w = writes(args);
          if (w === 'nothing') return 0;
          if (!w) return 1;
          disk.set(args[args.length - 1], Uint8Array.from([1, 2, 3]));
          return 0;
        }
      },
    },
  };
  globalThis.FileReader = class {
    readAsDataURL(blob) { blob.arrayBuffer().then((b) => { this.result = 'data:' + blob.type + ',' + b.byteLength; this.onload(); }); }
  };
  writes = () => true;
});
afterEach(() => { for (const [k, v] of Object.entries(saved)) globalThis[k] = v; });

const target = (extra = {}) => ({ kind: 'file', url: 'https://v.test/clip.mp4', ...extra });
const seekOf = (args) => (args.indexOf('-ss') >= 0 && args.indexOf('-ss') < args.indexOf('-i') ? Number(args[args.indexOf('-ss') + 1]) : null);

test('a busy ffmpeg still answers with the length and size read from the index', async () => {
  file = join(ftyp, index(), box('mdat', filled(100, 9)));
  assert.deepEqual(await grabFrame(target(), () => false), { ...FACTS, dataUrl: null, busy: true });
  assert.equal(runs.length, 0);
});

test('a retry that asks to skip while ffmpeg is busy requests nothing', async () => {
  file = join(ftyp, index());
  assert.deepEqual(await grabFrame(target({ skipIfBusy: true }), () => false), { dataUrl: null, busy: true });
  assert.deepEqual(asked, []);
  assert.equal((await grabFrame(target({ skipIfBusy: true }), () => true)).dataUrl, 'data:image/jpeg,3');
});

test('ffmpeg takes its frame a little in, past a black start', async () => {
  file = join(ftyp, index(), box('mdat', filled(100, 9)));
  const r = await grabFrame(target(), () => true);
  assert.deepEqual(r, { ...FACTS, dataUrl: 'data:image/jpeg,3' });
  assert.deepEqual(runs.map(seekOf), [1]);
});

test('ffmpeg seeks less far into a very short file', async () => {
  file = join(ftyp, box('moov', join(mvhd(1000, 5000), trak('vide', 1280, 720))), box('mdat', filled(100, 9)));
  await grabFrame(target(), () => true);
  assert.deepEqual(runs.map(seekOf), [0.5]);
});

test('ffmpeg takes the first frame when the seek gives no picture, by error or silently', async () => {
  file = join(ftyp, box('mdat', filled(100, 9))); // no index: length unknown
  for (const none of [false, 'nothing']) {
    runs = [];
    writes = (args) => (seekOf(args) === null ? true : none);
    const r = await grabFrame(target(), () => true);
    assert.equal(r.dataUrl, 'data:image/jpeg,3');
    assert.deepEqual(runs.map(seekOf), [1, null]);
  }
});

test('no picture either way: the facts are kept', async () => {
  file = join(ftyp, index());
  writes = () => false;
  assert.deepEqual(await grabFrame(target(), () => true), { ...FACTS, dataUrl: null });
  assert.equal(runs.length, 2);
});

test('facts only: a small read, nothing decoded', async () => {
  file = join(ftyp, index(), box('mdat', filled(3000 * KB, 9)));
  assert.deepEqual(await grabFrame(target({ factsOnly: true }), () => false), { ...FACTS, dataUrl: null });
  assert.deepEqual(asked, [[0, 256 * KB - 1]]);
  assert.equal(runs.length, 0);
});

test('facts only: an index after the media data is read from there', async () => {
  const media = box('mdat', filled(3000 * KB, 9));
  file = join(ftyp, media, index());
  assert.deepEqual(await grabFrame(target({ factsOnly: true }), () => false), { ...FACTS, dataUrl: null });
  assert.deepEqual(asked.map(([from]) => from), [0, ftyp.length + media.length]);
});

test('facts only: an index at the start that the small read cuts off is read whole', async () => {
  const moov = index(400 * KB);
  file = join(ftyp, moov, box('mdat', filled(3000 * KB, 9)));
  for (const answersRange of [true, false]) {
    ranges = answersRange;
    asked = [];
    assert.deepEqual(await grabFrame(target({ factsOnly: true }), () => false), { ...FACTS, dataUrl: null });
    assert.deepEqual(asked, [[0, 256 * KB - 1], [0, ftyp.length + moov.length - 1]]);
  }
});

test('facts only: a file that is not MP4/MOV is read once, for nothing', async () => {
  file = filled(3000 * KB, 9);
  assert.deepEqual(await grabFrame(target({ factsOnly: true }), () => false), { dataUrl: null });
  assert.equal(asked.length, 1);
});
