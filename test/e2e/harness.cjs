// Shared e2e harness: skip/check/expect helpers and the browser launch that
// run.cjs and the case files in cases/ build on. Dev-only.

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const fixture = require('./fixture.cjs');
const { findBrowser } = require('./browser.cjs');

const ROOT = path.resolve(__dirname, '..', '..');
const EXT = process.env.E2E_EXT ? path.resolve(ROOT, process.env.E2E_EXT) : ROOT;
const BASE = 'http://127.0.0.1:' + fixture.PORT + '/';

function skip(why) {
  console.log('SKIP e2e: ' + why);
  process.exit(0);
}

const results = [];
/** E2E_ONLY=25 (or "25,7") runs only the cases with those numbers. */
const ONLY = (process.env.E2E_ONLY || '').split(',').map((n) => n.trim()).filter(Boolean);
async function check(name, fn) {
  if (ONLY.length && !ONLY.includes(name.split('.')[0])) return;
  try {
    await fn();
    results.push([name, true]);
    console.log('PASS ' + name);
  } catch (err) {
    results.push([name, false]);
    console.log('FAIL ' + name + '\n     ' + (err && err.message || err).split('\n')[0]);
  }
}
function expect(cond, msg) { if (!cond) throw new Error(msg); }

function streams(file) {
  const r = spawnSync('ffprobe', ['-v', 'error', '-show_entries', 'stream=codec_type', '-of', 'csv=p=0', file]);
  return r.stdout.toString().split(/\s+/).filter(Boolean);
}

/**
 * Check the prerequisites (exits 0 with a SKIP message when one is missing),
 * start the fixture server and the browser with the extension loaded, and
 * return the environment the case files use: { check, expect, streams, sw,
 * files, dlDir, openPage, openPopup, readyToDownload, cardText, waitFor,
 * master } plus close(), which shuts the browser and server down.
 */
async function start() {
  const browser = findBrowser(process.env.E2E_BROWSER);
  if (!browser.exe) skip(browser.error);
  let chromium;
  if (browser.engine === 'chromium') {
    try { ({ chromium } = require('playwright-core')); } catch { skip('playwright-core not installed (npm i)'); }
  }
  if (!fs.existsSync(path.join(EXT, 'manifest.json'))) skip('no manifest.json in ' + EXT + ' (run npm run build first?)');
  const exe = browser.exe;
  for (const tool of ['ffmpeg', 'ffprobe']) {
    if (spawnSync(tool, ['-version']).status !== 0) skip(tool + ' not on PATH');
  }

  fixture.build();
  const server = await fixture.serve();
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'vdl-e2e-'));
  const dlDir = path.join(tmp, 'downloads');
  fs.mkdirSync(dlDir);
  // Firefox: bidi.cjs drives it over WebDriver BiDi with the same calls as
  // Playwright's, and `sw` runs code in an extension page instead of the
  // service worker. E2E_FF_IDLE_MS shortens its event-page idle timeout.
  const ctx = browser.engine === 'gecko'
    ? await require('./bidi.cjs').launchFirefox({
      exe, ext: EXT, root: ROOT, tmp, downloadsPath: dlDir, idleTimeoutMs: Number(process.env.E2E_FF_IDLE_MS) || 0,
    })
    : await chromium.launchPersistentContext(path.join(tmp, 'profile'), {
      executablePath: exe, headless: true, acceptDownloads: true, downloadsPath: dlDir,
      args: ['--disable-extensions-except=' + EXT, '--load-extension=' + EXT],
    });
  const close = async () => {
    await ctx.close();
    server.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  };

  try {
    const sw = browser.engine === 'gecko' ? ctx.background
      : ctx.serviceWorkers()[0] || await ctx.waitForEvent('serviceworker', { timeout: 15000 }).catch(() => {
        throw new Error(browser.name + ' did not load the extension from ' + EXT
          + ' (branded Chrome 137+ ignores --load-extension: use Chrome for Testing)');
      });
    const extBase = browser.engine === 'gecko' ? ctx.extensionBase : `chrome-extension://${new URL(sw.url()).host}/`;
    const ua = await sw.evaluate(() => navigator.userAgent);
    const versions = (ua.match(/(Edg|OPR|Chrome|Firefox)\/[\d.]+/g) || [ua]).join(' ');
    console.log('Browser: ' + browser.name + ' (' + versions + '), extension: '
      + (path.relative(ROOT, EXT).replace(/\\/g, '/') || '.')
      + (process.env.E2E_FF_IDLE_MS ? ', event-page idle timeout ' + process.env.E2E_FF_IDLE_MS + ' ms' : ''));
    // Firefox writes a download to "name.part" first.
    const files = () => fs.readdirSync(dlDir).filter((f) => !f.endsWith('.part'));

    async function openPage(name) {
      const page = await ctx.newPage();
      await page.goto(BASE + name);
      await page.waitForFunction(() => document.title.endsWith('loaded'));
      // By exact address: Firefox's match patterns can't hold the fixture's port.
      const tabId = await sw.evaluate(async (u) => (await chrome.tabs.query({})).find((t) => t.url === u).id, BASE + name);
      return { page, tabId };
    }
    async function openPopup(tabId) {
      const popup = await ctx.newPage();
      await popup.setViewportSize({ width: 380, height: 600 });
      popup.on('pageerror', (e) => console.log('     [popup error] ' + e.message));
      await popup.goto(`${extBase}popup/popup.html?tab=${tabId}`);
      return popup;
    }
    /** Wait for the master card's Download button (pressing "Again" if it shows ✓ Downloaded). */
    async function readyToDownload(popup) {
      await popup.waitForSelector('.card', { timeout: 15000 });
      const again = await popup.$('.card button.link-btn:text("Again")');
      if (again) await again.click();
      await popup.waitForSelector('.card .split .main', { timeout: 15000 });
    }
    const cardText = (popup) => popup.$eval('.card', (c) => c.innerText.replace(/\s+/g, ' ')).catch(() => '');
    async function waitFor(fn, ms, what) {
      const t0 = Date.now();
      for (;;) {
        const v = await fn();
        if (v) return v;
        if (Date.now() - t0 > ms) throw new Error('timed out waiting for ' + what);
        await new Promise((r) => setTimeout(r, 200));
      }
    }

    // Downloads must not open a Save As dialog in automation.
    const setup = await openPopup(-1);
    await setup.evaluate(() => chrome.runtime.sendMessage({ type: 'saveSettings', settings: { saveAs: false, notify: false } }));
    await setup.close();

    const master = await openPage('index.html');

    return {
      check, expect, streams, sw, files, dlDir, openPage, openPopup, readyToDownload, cardText, waitFor, master, close,
    };
  } catch (err) {
    await close();
    throw err;
  }
}

module.exports = { start, results };
