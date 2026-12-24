// Tests for test/e2e/browser.cjs (which browser binary the e2e run drives) and
// for the checks harness.cjs makes before it starts one.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const { findBrowser, isSnap } = require('./e2e/browser.cjs');
const { missingEncoders } = require('./e2e/harness.cjs');

const WIN_ENV = {
  LOCALAPPDATA: 'C:\\Users\\u\\AppData\\Local',
  ProgramFiles: 'C:\\Program Files',
  'ProgramFiles(x86)': 'C:\\Program Files (x86)',
};
const norm = (p) => p.replace(/\\/g, '/');
/** An exists() that knows only the given paths, compared with "/" separators. */
const only = (...paths) => (p) => paths.map(norm).includes(norm(p));
const noDirs = () => [];

test('no E2E_BROWSER means the newest Playwright Chromium', () => {
  const pw = 'C:/Users/u/AppData/Local/ms-playwright';
  const got = findBrowser('', {
    platform: 'win32', env: WIN_ENV,
    exists: only(pw, pw + '/chromium-1200/chrome-win64/chrome.exe', pw + '/chromium-1300/chrome-win64/chrome.exe'),
    readdir: () => ['chromium-1200', 'chromium-1300', 'ffmpeg-1011'],
  });
  assert.equal(norm(got.exe), pw + '/chromium-1300/chrome-win64/chrome.exe');
  assert.equal(got.name, 'chromium');
});

test('"chromium" with no Playwright build says how to get one', () => {
  const got = findBrowser('chromium', { platform: 'win32', env: WIN_ENV, exists: only(), readdir: noDirs });
  assert.equal(got.exe, null);
  assert.match(got.error, /npx playwright-core install chromium/);
});

test('"edge" on Windows finds msedge.exe under Program Files (x86)', () => {
  const exe = 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
  const got = findBrowser('edge', { platform: 'win32', env: WIN_ENV, exists: only(exe), readdir: noDirs });
  assert.equal(norm(got.exe), exe);
  assert.equal(got.name, 'edge');
});

test('"edge" on Linux finds the packaged binary', () => {
  const got = findBrowser('Edge', { platform: 'linux', env: {}, exists: only('/opt/microsoft/msedge/msedge'), readdir: noDirs });
  assert.equal(got.exe, '/opt/microsoft/msedge/msedge');
});

test('"opera" on Windows finds Opera, then Opera GX', () => {
  const opera = 'C:/Users/u/AppData/Local/Programs/Opera/opera.exe';
  const gx = 'C:/Users/u/AppData/Local/Programs/Opera GX/opera.exe';
  assert.equal(norm(findBrowser('opera', { platform: 'win32', env: WIN_ENV, exists: only(opera, gx), readdir: noDirs }).exe), opera);
  assert.equal(norm(findBrowser('opera', { platform: 'win32', env: WIN_ENV, exists: only(gx), readdir: noDirs }).exe), gx);
});

test('a named browser that is not installed gives an error naming it', () => {
  const got = findBrowser('opera', { platform: 'win32', env: WIN_ENV, exists: only(), readdir: noDirs });
  assert.equal(got.exe, null);
  assert.match(got.error, /opera not found/);
});

test('anything else is taken as a path to a browser binary', () => {
  const exe = 'D:/browsers/chrome-for-testing/chrome.exe';
  const got = findBrowser(exe, { platform: 'win32', env: WIN_ENV, exists: only(exe), readdir: noDirs });
  assert.equal(got.exe, exe);
  assert.equal(got.name, 'chrome.exe');
  assert.match(findBrowser('D:/nope.exe', { platform: 'win32', env: WIN_ENV, exists: only(), readdir: noDirs }).error,
    /no browser at D:\/nope\.exe/);
});

test('"firefox" on Windows finds firefox.exe and marks the Gecko engine', () => {
  const exe = 'C:/Program Files/Mozilla Firefox/firefox.exe';
  const got = findBrowser('firefox', { platform: 'win32', env: WIN_ENV, exists: only(exe), readdir: noDirs });
  assert.equal(norm(got.exe), exe);
  assert.equal(got.name, 'firefox');
  assert.equal(got.engine, 'gecko');
});

test('Chromium-based browsers are marked as the Chromium engine', () => {
  const exe = 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
  assert.equal(findBrowser('edge', { platform: 'win32', env: WIN_ENV, exists: only(exe), readdir: noDirs }).engine, 'chromium');
});

test('a path to a Firefox binary is the Gecko engine', () => {
  const exe = '/opt/firefox-nightly/firefox';
  assert.equal(findBrowser(exe, { platform: 'linux', env: {}, exists: only(exe), readdir: noDirs }).engine, 'gecko');
});

test("Playwright's Chromium is found on ARM64 Linux too", () => {
  const pw = '/home/u/.cache/ms-playwright';
  const exe = pw + '/chromium-1259/chrome-linux-arm64/chrome';
  const got = findBrowser('', { platform: 'linux', env: {}, home: '/home/u', exists: only(pw, exe), readdir: () => ['chromium-1259'] });
  assert.equal(got.exe, exe);
});

test('on Linux, the Chromium setup-ubuntu.sh puts in /ms-playwright is found when the home folder has none', () => {
  const shared = '/ms-playwright/chromium-1259/chrome-linux64/chrome';
  const own = '/home/u/.cache/ms-playwright/chromium-1200/chrome-linux64/chrome';
  const find = (env, ...paths) => findBrowser('', {
    platform: 'linux', env, home: '/home/u',
    exists: (p) => paths.some((x) => x === p || x.startsWith(p + '/')),
    readdir: (dir) => paths.filter((x) => x.startsWith(dir + '/')).map((x) => x.slice(dir.length + 1).split('/')[0]),
  }).exe;
  assert.equal(find({}, shared), shared);
  assert.equal(find({}, '/home/u/.cache/ms-playwright/ffmpeg-1011/ffmpeg-linux', shared), shared, 'a home folder without Chromium');
  assert.equal(find({}, own, shared), own, 'the home folder comes first');
  assert.equal(find({ PLAYWRIGHT_BROWSERS_PATH: '/elsewhere' }, shared), null, 'the variable is taken at its word');
});

test('isSnap knows a Snap by its folder, and Ubuntu\'s /usr/bin stub by what it starts', () => {
  const stub = () => Buffer.from('#!/bin/sh\nexec /snap/bin/firefox "$@"\n');
  const deb = () => Buffer.from('#!/bin/sh\nexec /usr/lib/firefox/firefox "$@"\n');
  const unreadable = () => { throw new Error('EACCES'); };
  assert.equal(isSnap('/snap/bin/chromium', unreadable), true);
  assert.equal(isSnap('/usr/bin/firefox', stub), true);
  assert.equal(isSnap('/usr/bin/firefox', deb), false);
  assert.equal(isSnap('/usr/bin/firefox', unreadable), false);
});

test('missingEncoders names what a cut-down ffmpeg leaves out', () => {
  const line = (name, kind = 'V') => ` ${kind}....D ${name.padEnd(20)} ${name} for H.264 (codec h264)`;
  const fedora = [' V..... = Video', ' ------', line('libopenh264'), line('prores'), line('aac', 'A'), line('pcm_s16le', 'A'), line('libmp3lame', 'A')];
  assert.deepEqual(missingEncoders(fedora.join('\n')), ['libx264']);
  assert.deepEqual(missingEncoders([...fedora, line('libx264')].join('\r\n')), []);
});

test('a skipped e2e run exits 0, or 1 when E2E_REQUIRED=1', () => {
  const run = (env) => spawnSync(process.execPath, [fileURLToPath(new URL('./e2e/run.cjs', import.meta.url))],
    { encoding: 'utf8', env: { ...process.env, E2E_REQUIRED: '', E2E_BROWSER: '/no/such/browser', ...env } });
  const optional = run({});
  assert.match(optional.stdout, /^SKIP e2e: no browser at/);
  assert.equal(optional.status, 0);
  const required = run({ E2E_REQUIRED: '1' });
  assert.match(required.stdout, /^SKIP e2e: no browser at/);
  assert.equal(required.status, 1);
});

test('with E2E_REQUIRED=1 a run in which no case ran exits 1 and names E2E_ONLY', () => {
  // run.cjs ends with process.exit(0) when nothing failed, and so does this.
  const run = (required, ran) => spawnSync(process.execPath, ['-e', `
    const h = require(${JSON.stringify(fileURLToPath(new URL('./e2e/harness.cjs', import.meta.url)))});
    h.failIfNothingRan();
    ${ran ? "h.results.push(['99. a case', true]);" : ''}
    process.exit(0);`], { encoding: 'utf8', env: { ...process.env, E2E_REQUIRED: required, E2E_ONLY: '99' } });
  const nothing = run('1', false);
  assert.equal(nothing.status, 1, nothing.stderr);
  assert.match(nothing.stdout, /no case ran.*E2E_ONLY=99/);
  assert.equal(run('1', true).status, 0);
  assert.equal(run('', false).status, 0);
});
