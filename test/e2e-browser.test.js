// Tests for test/e2e/browser.cjs: which browser binary the e2e run drives.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const { findBrowser } = createRequire(import.meta.url)('./e2e/browser.cjs');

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
