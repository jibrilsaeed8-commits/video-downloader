// Tests for scripts/build.mjs: which files ship, each browser's manifest, and
// the zip writer (read back with a small reader below).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import zlib from 'node:zlib';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { MIN_NODE, TARGETS, manifestFor, nodeProblem, shipList, zip } from '../scripts/build.mjs';

const BASE = {
  manifest_version: 3,
  name: 'Video Downloader',
  version: '0.2.0',
  minimum_chrome_version: '111',
  permissions: ['webRequest', 'downloads', 'offscreen', 'notifications'],
  background: { service_worker: 'background/service_worker.js', type: 'module' },
};

test('the targets are chrome, edge, opera and firefox', () => {
  assert.deepEqual(TARGETS, ['chrome', 'edge', 'opera', 'firefox']);
});

test('the Chromium targets keep the manifest as it is', () => {
  for (const t of ['chrome', 'edge', 'opera']) assert.deepEqual(manifestFor(BASE, t), BASE);
});

test('firefox: the service worker runs in an event page of its own (background/background.html)', () => {
  assert.deepEqual(manifestFor(BASE, 'firefox').background, { page: 'background/background.html' });
});

test('firefox: drops the Chrome-only offscreen permission and minimum_chrome_version', () => {
  const m = manifestFor(BASE, 'firefox');
  assert.deepEqual(m.permissions, ['webRequest', 'downloads', 'notifications']);
  assert.equal('minimum_chrome_version' in m, false);
});

test('firefox: gecko settings carry the add-on id, Firefox 128+ and no data collection', () => {
  assert.deepEqual(manifestFor(BASE, 'firefox').browser_specific_settings, {
    gecko: {
      id: 'video-downloader@extension',
      strict_min_version: '128.0',
      data_collection_permissions: { required: ['none'] },
    },
  });
});

test('manifestFor returns a copy, not the source object', () => {
  const m = manifestFor(BASE, 'edge');
  m.background.service_worker = 'x.js';
  assert.equal(BASE.background.service_worker, 'background/service_worker.js');
});

test('manifestFor rejects an unknown browser', () => {
  assert.throws(() => manifestFor(BASE, 'netscape'), /unknown browser: netscape/);
});

test('shipList keeps the extension and drops dev files', () => {
  const all = [
    'manifest.json', 'LICENSE', 'README.md', 'PLAN.md', 'package.json', 'package-lock.json',
    'background/service_worker.js', 'content/content.js', 'offscreen/offscreen.html',
    'popup/popup.html', 'icons/icon16.png', 'vendor/ffmpeg/ffmpeg-core.wasm', 'vendor/ffmpeg/README.md',
    'helper/install.ps1', 'test/build.test.js', 'test/e2e/run.cjs', 'docs/BACKLOG.md', 'scripts/build.mjs',
    'node_modules/playwright-core/index.js', 'dist/edge/manifest.json', '.superpowers/x/progress.md',
  ];
  assert.deepEqual(shipList(all), [
    'LICENSE', 'background/service_worker.js', 'content/content.js', 'helper/install.ps1', 'icons/icon16.png',
    'manifest.json', 'offscreen/offscreen.html', 'popup/popup.html',
    'vendor/ffmpeg/README.md', 'vendor/ffmpeg/ffmpeg-core.wasm',
  ]);
});

/** Reads a zip's local file entries back: [{ name, data }]. */
function unzip(buf) {
  const out = [];
  let at = 0;
  while (buf.readUInt32LE(at) === 0x04034b50) {
    const method = buf.readUInt16LE(at + 8);
    const crc = buf.readUInt32LE(at + 14);
    const csize = buf.readUInt32LE(at + 18);
    const size = buf.readUInt32LE(at + 22);
    const nlen = buf.readUInt16LE(at + 26);
    const xlen = buf.readUInt16LE(at + 28);
    const name = buf.toString('utf8', at + 30, at + 30 + nlen);
    const body = buf.subarray(at + 30 + nlen + xlen, at + 30 + nlen + xlen + csize);
    const data = method === 8 ? zlib.inflateRawSync(body) : Buffer.from(body);
    assert.equal(data.length, size, name + ' size');
    assert.equal(zlib.crc32(data), crc, name + ' crc');
    out.push({ name, data });
    at += 30 + nlen + xlen + csize;
  }
  if (out.length) assert.equal(buf.readUInt32LE(at), 0x02014b50, 'central directory follows the entries');
  const end = buf.length - 22;
  assert.equal(buf.readUInt32LE(end), 0x06054b50, 'end record');
  assert.equal(buf.readUInt16LE(end + 10), out.length, 'entry count');
  return out;
}

test('zip writes entries a reader gets back unchanged', () => {
  const text = Buffer.from('{"name":"Video Downloader"}'.repeat(50));
  const bin = Buffer.from([0, 1, 2, 3, 255, 254]);
  const got = unzip(zip([
    { name: 'manifest.json', data: text },
    { name: 'icons/icon16.png', data: bin },
  ]));
  assert.deepEqual(got.map((e) => e.name), ['manifest.json', 'icons/icon16.png']);
  assert.deepEqual(got[0].data, text);
  assert.deepEqual(got[1].data, bin);
});

test('zip of no files is a valid empty archive', () => {
  assert.deepEqual(unzip(zip([])), []);
});

test('nodeProblem names the Node it needs and the one it found, only when that one has no zlib.crc32', () => {
  for (const old of ['18.19.1', '20.14.0', '22.1.0']) {
    assert.match(nodeProblem(old, undefined), /Node 22\.2 or newer/);
    assert.ok(nodeProblem(old, undefined).includes(old), old);
  }
  for (const ok of ['20.19.2', '22.2.0', '26.15.0']) assert.equal(nodeProblem(ok, () => 0), '', ok);
});

test('package.json asks for the Node the build names', () => {
  const pkg = JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
  assert.equal(pkg.engines.node, '>=' + MIN_NODE);
});

/**
 * Starts the build the way another Node would: its version, and zlib.crc32 taken
 * away or not. The unknown browser name stops it before it writes anything.
 */
function buildOnNode(version, crc32) {
  const other = 'data:text/javascript,import zlib from "node:zlib";'
    + `Object.defineProperty(process,"versions",{value:{...process.versions,node:"${version}"}});`
    + (crc32 ? '' : 'delete zlib.crc32;');
  return spawnSync(process.execPath, ['--import', other, fileURLToPath(new URL('../scripts/build.mjs', import.meta.url)), 'no-such-browser'],
    { encoding: 'utf8' });
}

test('the build stops on an old Node with a message, before doing anything', () => {
  const r = buildOnNode('18.19.1', false); // Ubuntu 24.04's own
  assert.equal(r.status, 1);
  assert.match(r.stderr, /Node 22\.2 or newer.*18\.19\.1/);
  assert.doesNotMatch(r.stderr, /unknown browser/);
});

test("the build does not turn away Debian 13's Node 20, which has what it needs", () => {
  assert.match(buildOnNode('20.19.2', true).stderr, /unknown browser/);
});
