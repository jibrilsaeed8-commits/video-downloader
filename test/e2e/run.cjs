// End-to-end tests: load the unpacked extension in a Chromium-based browser
// (Playwright's Chromium by default), drive the real popup against the local
// HLS fixture. Dev-only.
//
//   npm run e2e
//
//   E2E_ONLY=25 npm run e2e        (only case 25; "25,7" for several)
//   E2E_BROWSER=edge npm run e2e   (Edge; also "opera" or a browser path: see browser.cjs)
//   E2E_EXT=dist/edge npm run e2e  (load a built folder instead of the source)
//
// Needs: `npm i` (playwright-core), a Playwright Chromium build
// (npx playwright-core install chromium) or the browser named, and ffmpeg +
// ffprobe on PATH.
// Skips (exit 0) with a message when any of those is missing.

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

(async () => {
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

    await check('1. separate-audio master: default 720p, MP4 with video + audio', async () => {
      const popup = await openPopup(master.tabId);
      await popup.waitForSelector('.card .split .main', { timeout: 15000 });
      const sel = await popup.$eval('.card .select', (b) => b.innerText);
      expect(/720p/.test(sel), 'default option should be 720p, got "' + sel + '"');
      const before = files().length;
      await popup.click('.card .split .main');
      await waitFor(async () => /Downloaded/.test(await cardText(popup)), 60000, '✓ Downloaded');
      await waitFor(() => files().length > before, 10000, 'file on disk');
      const newest = files().map((f) => path.join(dlDir, f)).sort((a, b) => fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs)[0];
      const s = streams(newest);
      expect(s.includes('video') && s.includes('audio'), 'expected video+audio streams, got ' + s.join(','));
      await popup.close();
    });

    await check('2. popup closed mid-download keeps progress', async () => {
      let popup = await openPopup(master.tabId);
      await readyToDownload(popup);
      await popup.click('.card .split .main');
      await waitFor(async () => /Waiting|segments|Starting/.test(await cardText(popup)), 10000, 'job to start');
      await popup.close();
      popup = await openPopup(master.tabId);
      await popup.waitForSelector('.card', { timeout: 15000 });
      await popup.waitForTimeout(500);
      const txt = await cardText(popup);
      expect(/Waiting|segments|Starting|Muxing|Saving|Downloaded/.test(txt), 'card is idle after reopen: "' + txt + '"');
      await waitFor(async () => /Downloaded/.test(await cardText(popup)), 60000, 'finish');
      await popup.close();
    });

    await check('3. clear list mid-download → Downloads strip, still completes', async () => {
      const popup = await openPopup(master.tabId);
      await readyToDownload(popup);
      const before = files().length;
      await popup.click('.card .split .main');
      await waitFor(async () => /Waiting|segments|Starting/.test(await cardText(popup)), 10000, 'job to start');
      await popup.click('#ftr-clear');
      await popup.waitForSelector('#strip:not([hidden]) .strip-row', { timeout: 5000 });
      await waitFor(() => files().length > before, 60000, 'file on disk');
      const view = await popup.$eval('#hdr-title', (t) => t.textContent);
      expect(view === 'Video Downloader', 'list view should stay open while a download runs, got "' + view + '"');
      await waitFor(async () => popup.$eval('#strip', (s) => s.hidden), 10000, 'strip to empty');
      await popup.close();
    });

    await check('3b. Cancel button survives progress updates and stops the job', async () => {
      await master.page.reload(); // case 3 cleared this tab's list
      await master.page.waitForFunction(() => document.title.endsWith('loaded'));
      const popup = await openPopup(master.tabId);
      await readyToDownload(popup);
      const before = files().length;
      await popup.click('.card .split .main');
      await popup.waitForSelector('.card .prog-text', { timeout: 10000 });
      const btn = await popup.$('.card .state-line .btn');
      const first = await popup.$eval('.card .prog-text', (t) => t.textContent);
      await waitFor(async () => (await popup.$eval('.card .prog-text', (t) => t.textContent).catch(() => first)) !== first, 20000, 'progress to move');
      expect(await btn.evaluate((b) => b.isConnected), 'Cancel button was rebuilt by a progress update');
      await btn.click();
      await popup.waitForSelector('.card .split .main', { timeout: 10000 });
      await popup.waitForTimeout(1500);
      expect(files().length === before, 'a cancelled download still saved a file');
      await popup.close();
    });

    await check('4. all-ciphered source renders as a locked card', async () => {
      const popup = await openPopup(master.tabId);
      await popup.evaluate((tabId) => chrome.runtime.sendMessage({
        type: 'addCapture', tabId,
        entry: {
          url: 'https://www.youtube.com/watch?v=lockedTest&itag=22', kind: 'progressive', extractor: true,
          source: 'youtube', videoId: 'lockedTest', ciphered: true, pageTitle: 'Locked Test - YouTube',
          pageUrl: 'https://www.youtube.com/watch?v=lockedTest',
        },
      }), master.tabId);
      await waitFor(async () => /Locked by the site/.test(await popup.evaluate(() => document.body.innerText)), 5000, 'locked card');
      expect(!(await popup.$('.card:has(.locked) .split')), 'locked card must not have a Download button');
      await popup.close();
    });

    await check('5. junk filter hides a 5 s clip, "1 hidden" shown', async () => {
      const short = await openPage('short.html');
      await short.page.waitForTimeout(800);
      const popup = await openPopup(short.tabId);
      await popup.waitForTimeout(1500);
      await popup.click('#hdr-back').catch(() => {}); // auto "No video?" may have opened
      const link = await popup.$eval('#hidden-link', (l) => (l.hidden ? '' : l.textContent));
      expect(/^1 hidden/.test(link), 'expected "1 hidden", got "' + link + '"');
      expect((await popup.$$('.card')).length === 0, 'no visible cards expected');
      await popup.close();
      await short.page.close();
    });

    await check('6. Force detection re-probes a stream that failed', async () => {
      const flaky = await openPage('flaky.html');
      await flaky.page.waitForTimeout(800);
      const popup = await openPopup(flaky.tabId);
      await popup.waitForSelector('#view-nodetect:not([hidden]) .btn.primary', { timeout: 5000 });
      expect((await popup.$$('.card')).length === 0, 'failed probe should not show a card yet');
      await popup.click('#view-nodetect .btn.primary');
      await popup.waitForSelector('.card .split .main', { timeout: 10000 });
      await popup.close();
      await flaky.page.close();
    });
    await check('7. CDN that needs the page Referer: one merged HLS card + MP4 file both download', async () => {
      const strict = await openPage('strict.html');
      await strict.page.waitForTimeout(1500);
      const popup = await openPopup(strict.tabId);
      const hlsCard = '.card:has(.badge.hls)';
      await popup.waitForSelector(hlsCard + ' .split .main', { timeout: 15000 });
      expect((await popup.$$(hlsCard)).length === 1, 'the two quality playlists should be one card');
      await popup.click(hlsCard + ' .select');
      const qualities = await popup.$$eval('.pop[role=listbox] .item', (els) => els.map((e) => e.textContent).join(' | '));
      expect(/360/.test(qualities) && /720/.test(qualities), 'listbox should offer 360p and 720p, got: ' + qualities);
      await popup.keyboard.press('Escape');

      let before = files().length;
      await popup.click(hlsCard + ' .split .main');
      await waitFor(async () => /Downloaded/.test(await popup.$eval(hlsCard, (c) => c.innerText).catch(() => '')), 60000, 'HLS Downloaded');
      await waitFor(() => files().length > before, 10000, 'HLS file on disk');

      const fileCard = '.card:has(.badge.file)';
      await popup.waitForSelector(fileCard + ' .split .main', { timeout: 5000 });
      before = files().length;
      await popup.click(fileCard + ' .split .main');
      await waitFor(async () => {
        if (await popup.$(fileCard + ' .err')) throw new Error('file download failed: ' + await popup.$eval(fileCard + ' .err', (e) => e.textContent));
        return /Downloaded/.test(await popup.$eval(fileCard, (c) => c.innerText).catch(() => ''));
      }, 30000, 'file Downloaded');
      await waitFor(() => files().length > before, 10000, 'MP4 file on disk');
      await popup.close();
      await strict.page.close();
    });
    await check('8. a ".mp4" link that serves a web page gets no card', async () => {
      const nv = await openPage('nonvideo.html');
      await nv.page.waitForTimeout(1500);
      const popup = await openPopup(nv.tabId);
      await popup.waitForSelector('.card:has(.badge.hls)', { timeout: 15000 });
      await popup.waitForTimeout(1500); // the type check runs after the capture
      const fileCards = await popup.$$('.card:has(.badge.file)');
      expect(fileCards.length === 0, 'web page shown as a FILE card');
      const hidden = await popup.$eval('#hidden-link', (l) => (l.hidden ? '' : l.textContent));
      expect(hidden === '', 'web page counted as a hidden video: ' + hidden);
      await popup.close();
      await nv.page.close();
    });
    await check('9. MP3: picked from the stream list, and "Download as MP3" on a file', async () => {
      const strict = await openPage('strict.html');
      await strict.page.waitForTimeout(1500);
      const popup = await openPopup(strict.tabId);
      const hlsCard = '.card:has(.badge.hls)';
      const fileCard = '.card:has(.badge.file)';
      await popup.waitForSelector(hlsCard, { timeout: 15000 });
      for (const again of await popup.$$('.card button.link-btn:text("Again")')) await again.click();
      await popup.waitForSelector(hlsCard + ' .split .main', { timeout: 15000 });

      await popup.click(hlsCard + ' .select');
      const rows = await popup.$$eval('.pop[role=listbox] .item', (els) => els.map((e) => e.textContent));
      const mp3Rows = rows.filter((r) => r.startsWith('MP3'));
      expect(mp3Rows.length === 3 && /320 kbps/.test(mp3Rows[0]), 'expected MP3 320/192/128 rows, got: ' + rows.join(' | '));
      await popup.click('.pop[role=listbox] .item:has-text("MP3 · 192 kbps")');
      const sel = await popup.$eval(hlsCard + ' .select', (b) => b.innerText);
      expect(/MP3/.test(sel) && /192k/.test(sel), 'dropdown should show MP3 192k, got "' + sel + '"');

      // Playwright stores downloads under random names: check the newest file's
      // codec, and the name the extension asked for in its history.
      const newest = () => files().map((f) => path.join(dlDir, f)).sort((a, b) => fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs)[0];
      const checkMp3 = async (what) => {
        const r = spawnSync('ffprobe', ['-v', 'error', '-show_entries', 'stream=codec_name,codec_type', '-of', 'csv=p=0', newest()]);
        const out = r.stdout.toString().trim();
        expect(out === 'mp3,audio', what + ' should hold only an MP3 audio stream, got: ' + out);
        const { history } = await sw.evaluate(() => chrome.storage.local.get('history'));
        expect(/\.mp3$/.test(history[0].filename), what + ' saved as "' + history[0].filename + '"');
      };
      const finishedOk = (card, what) => waitFor(async () => {
        if (await popup.$(card + ' .err')) throw new Error(what + ' failed: ' + await popup.$eval(card + ' .err', (e) => e.textContent));
        return /Downloaded/.test(await popup.$eval(card, (c) => c.innerText).catch(() => ''));
      }, 90000, what + ' Downloaded');

      let before = files().length;
      await popup.click(hlsCard + ' .split .main');
      await finishedOk(hlsCard, 'stream MP3');
      await waitFor(() => files().length > before, 10000, 'stream MP3 on disk');
      await checkMp3('stream MP3');

      await popup.waitForSelector(fileCard + ' .split .more', { timeout: 5000 });
      before = files().length;
      await popup.click(fileCard + ' .split .more');
      await popup.click('.pop[role=menu] .item:has-text("Download as MP3")');
      await finishedOk(fileCard, 'file MP3');
      await waitFor(() => files().length > before, 10000, 'file MP3 on disk');
      await checkMp3('file MP3');
      await popup.close();
      await strict.page.close();
    });
    await check('10. cards with no site preview get a frame of the video (file + HLS)', async () => {
      const strict = await openPage('strict.html');
      await strict.page.waitForTimeout(1500);
      const popup = await openPopup(strict.tabId);
      for (const badge of ['file', 'hls']) {
        const img = '.card:has(.badge.' + badge + ') .thumb img.cover';
        await waitFor(async () => (await popup.$eval(img, (i) => i.src).catch(() => '')).startsWith('data:image/jpeg'), 30000, badge + ' card frame');
        const w = await popup.$eval(img, (i) => i.naturalWidth);
        expect(w === 240, badge + ' frame should be 240px wide, got ' + w);
      }
      await popup.close();
      await strict.page.close();
    });
    await check('25. MOV files: a preview frame even with the index at the end or ProRes; the quality shows', async () => {
      const mov = await openPage('mov.html');
      await mov.page.waitForTimeout(1500);
      const popup = await openPopup(mov.tabId);
      // Both cards carry the page title: tell them apart by length.
      const card = (name) => '.card:has(.badge.file):has-text("' + { clipend: '0:40', prores: '0:25' }[name] + '")';
      for (const name of ['clipend', 'prores']) {
        const img = card(name) + ' .thumb img.cover';
        await waitFor(async () => (await popup.$eval(img, (i) => i.src).catch(() => '')).startsWith('data:image/jpeg'), 45000, name + ' frame');
      }
      const sel = await popup.$eval(card('clipend') + ' .select', (b) => b.innerText);
      expect(/720p/.test(sel), 'the H.264 MOV should show 720p, got "' + sel + '"');
      // ProRes: browsers can't play it, so its size (and in Firefox its 0:25) come from the file's index.
      const pro = await popup.$eval(card('prores') + ' .select', (b) => b.innerText);
      expect(/180p/.test(pro), 'the ProRes MOV should show 180p, got "' + pro + '"');
      await popup.close();
      await mov.page.close();
    });
    await check('26. one fMP4 playlist with no master: its quality shows, no MP3 rows without sound, and it downloads', async () => {
      const v = await openPage('vertical.html');
      const popup = await openPopup(v.tabId);
      await readyToDownload(popup);
      const sel = await popup.$eval('.card .select', (b) => b.innerText);
      expect(/640p/.test(sel), 'the portrait 360x640 stream should show 640p, got "' + sel + '"');
      await popup.click('.card .select');
      await popup.waitForSelector('.pop[role=listbox] .item', { timeout: 5000 });
      const rows = await popup.$$eval('.pop[role=listbox] .item', (els) => els.map((e) => e.innerText.replace(/\s+/g, ' ')));
      expect(rows.length === 1 && !rows.some((r) => /MP3/.test(r)), 'one row and no MP3 for a stream with no sound, got ' + rows.join(' | '));
      await popup.keyboard.press('Escape');
      const before = files().length;
      await popup.click('.card .split .main');
      await waitFor(async () => /Downloaded/.test(await cardText(popup)), 60000, '✓ Downloaded');
      await waitFor(() => files().length > before, 10000, 'file on disk');
      const newest = files().map((f) => path.join(dlDir, f)).sort((a, b) => fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs)[0];
      expect(streams(newest).join(',') === 'video', 'expected one video stream, got ' + streams(newest).join(','));
      await popup.close();
      await v.page.close();
    });
    await check('11. qualities named in the page script join the stream card', async () => {
      const mq = await openPage('multiq.html');
      const popup = await openPopup(mq.tabId);
      const hlsCard = '.card:has(.badge.hls)';
      await popup.waitForSelector(hlsCard + ' .split .main', { timeout: 15000 });
      let rows = '';
      await waitFor(async () => {
        await popup.click(hlsCard + ' .select');
        rows = await popup.$$eval('.pop[role=listbox] .item', (els) => els.map((e) => e.textContent).join(' | '));
        await popup.keyboard.press('Escape');
        return /360/.test(rows) && /720/.test(rows);
      }, 15000, 'listbox with 360 and 720').catch((e) => { throw new Error(e.message + ', last rows: ' + rows); });
      await popup.waitForTimeout(2000); // the 5 s hint is probed too: it must not become a card
      const cards = (await popup.$$('.card')).length;
      expect(cards === 1, 'expected one card, got ' + cards);
      const hidden = await popup.$eval('#hidden-link', (l) => (l.hidden ? '' : l.textContent));
      expect(hidden === '', 'hints must not count as hidden: ' + hidden);
      await popup.close();
      await mq.page.close();
    });
    await check('12. DASH: qualities listed, MP4 with video + audio, MP3', async () => {
      const d = await openPage('dash.html');
      const popup = await openPopup(d.tabId);
      const card = '.card:has(.badge.dash)';
      await popup.waitForSelector(card + ' .split .main', { timeout: 15000 });
      await popup.click(card + ' .select');
      const rows = await popup.$$eval('.pop[role=listbox] .item', (els) => els.map((e) => e.textContent).join(' | '));
      await popup.keyboard.press('Escape');
      expect(/360/.test(rows) && /720/.test(rows), 'listbox should offer 360p and 720p, got: ' + rows);

      const newest = () => files().map((f) => path.join(dlDir, f)).sort((a, b) => fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs)[0];
      const finishedOk = (what) => waitFor(async () => {
        if (await popup.$(card + ' .err')) throw new Error(what + ' failed: ' + await popup.$eval(card + ' .err', (e) => e.textContent));
        return /Downloaded/.test(await popup.$eval(card, (c) => c.innerText).catch(() => ''));
      }, 90000, what + ' Downloaded');

      let before = files().length;
      await popup.click(card + ' .split .main');
      await finishedOk('DASH MP4');
      await waitFor(() => files().length > before, 10000, 'DASH MP4 on disk');
      const s = streams(newest());
      expect(s.includes('video') && s.includes('audio'), 'expected video+audio streams, got ' + s.join(','));
      let { history } = await sw.evaluate(() => chrome.storage.local.get('history'));
      expect(/\.mp4$/.test(history[0].filename), 'DASH video saved as "' + history[0].filename + '"');

      await popup.click(card + ' button.link-btn:text("Again")').catch(() => {});
      await popup.click(card + ' .select');
      await popup.click('.pop[role=listbox] .item:has-text("MP3 · 192 kbps")');
      before = files().length;
      await popup.click(card + ' .split .main');
      await finishedOk('DASH MP3');
      await waitFor(() => files().length > before, 10000, 'DASH MP3 on disk');
      const r = spawnSync('ffprobe', ['-v', 'error', '-show_entries', 'stream=codec_name,codec_type', '-of', 'csv=p=0', newest()]);
      expect(r.stdout.toString().trim() === 'mp3,audio', 'DASH MP3 should hold only MP3 audio, got: ' + r.stdout.toString().trim());
      ({ history } = await sw.evaluate(() => chrome.storage.local.get('history')));
      expect(/\.mp3$/.test(history[0].filename), 'DASH MP3 saved as "' + history[0].filename + '"');
      await popup.close();
      await d.page.close();
    });
    await check('14. a card hidden after "N hidden" was clicked still hides', async () => {
      const p = await openPage('index.html');
      const popup = await openPopup(p.tabId);
      const card = '.card:has(.badge.hls)';
      await popup.waitForSelector(card + ' .x-btn', { timeout: 15000 });
      const hiddenText = () => popup.$eval('#hidden-link', (l) => (l.hidden ? '' : l.textContent)).catch(() => '');
      await popup.click(card + ' .x-btn');
      await waitFor(async () => !(await popup.$(card)) && /1 hidden/.test(await hiddenText()), 5000, 'card hidden');
      await popup.click('#hidden-link');
      await waitFor(async () => Boolean(await popup.$(card)), 5000, 'card revealed');
      await popup.click(card + ' .x-btn');
      await waitFor(async () => !(await popup.$(card)), 5000, 'card hidden again after reveal');
      expect(/1 hidden/.test(await hiddenText()), 'expected "1 hidden" after hiding again, got "' + await hiddenText() + '"');
      await popup.close();
      await p.page.close();
    });
    await check('16. hiding works while downloads run: hide, reveal, hide again', async () => {
      const mq = await openPage('multiq.html'); // HLS pieces are served slowly: the job runs a while
      const popup = await openPopup(mq.tabId);
      const card = '.card:has(.badge.hls)';
      await popup.waitForSelector(card + ' .x-btn', { timeout: 15000 });
      await popup.click(card + ' button.link-btn:text("Again")').catch(() => {});
      await popup.click(card + ' .split .main');
      await waitFor(async () => /segments|Starting/.test(await popup.$eval(card, (c) => c.innerText).catch(() => '')), 15000, 'download running');
      const hiddenText = () => popup.$eval('#hidden-link', (l) => (l.hidden ? '' : l.textContent)).catch(() => '');
      const stripRows = () => popup.$$eval('#strip .strip-row', (r) => r.length).catch(() => 0);

      await popup.click(card + ' .x-btn');
      await waitFor(async () => !(await popup.$(card)) && /1 hidden/.test(await hiddenText()) && (await stripRows()) === 1, 5000, 'hidden while downloading, job in the strip');
      await popup.click('#hidden-link');
      await waitFor(async () => Boolean(await popup.$(card)) && (await stripRows()) === 0, 5000, 'revealed with its progress');
      expect(/segments|Starting|Muxing|Saving|Downloaded/.test(await popup.$eval(card, (c) => c.innerText)), 'revealed card shows its download');
      await popup.click(card + ' .x-btn');
      await waitFor(async () => !(await popup.$(card)) && /1 hidden/.test(await hiddenText()), 5000, 'hidden again while downloading');

      await popup.click('#strip .strip-row button:text("Cancel")').catch(() => {});
      await popup.close();
      await mq.page.close();
    });
    await check('17. UI sounds played through <audio> get no FILE cards', async () => {
      const p = await openPage('sounds.html');
      const popup = await openPopup(p.tabId);
      await popup.waitForSelector('.card:has(.badge.file)', { timeout: 15000 });
      await new Promise((ok) => setTimeout(ok, 2000)); // the file check of "sound" runs in the background
      const cards = await popup.$$eval('.card', (els) => els.length);
      const stored = await sw.evaluate(async (t) => (await chrome.storage.session.get('captures:' + t))['captures:' + t] || [], p.tabId);
      const sounds = stored.filter((e) => /open\.mp3|\/sound$/.test(e.url) && !e.notMedia).map((e) => e.url.split('/').pop());
      expect(sounds.length === 0, 'sounds kept as captures: ' + sounds.join(', '));
      expect(cards === 1, 'expected only the video card, got ' + cards);
      await popup.close();
      await p.page.close();
    });
    await check('18. a dubbed audio track is an MP3 row (no M4A), fits the popup, and downloads as MP3', async () => {
      const p = await openPage('dub.html');
      const popup = await openPopup(p.tabId);
      const card = '.card:has(.badge.hls)';
      await popup.waitForSelector(card + ' .split .main', { timeout: 15000 });
      await popup.click(card + ' .select');
      const rows = await popup.$$eval('.pop[role=listbox] .item', (els) => els.map((e) => e.firstChild.textContent));
      expect(rows.includes('MP3 · 192 kbps · Deutsch - dubbed') && !rows.some((r) => /^M4A · (Deutsch|Portugu)/.test(r)),
        'dubbed tracks should be MP3 rows only, got: ' + rows.join(' | '));
      const fit = await popup.$eval('.pop[role=listbox]', (pop) => {
        const p = pop.getBoundingClientRect();
        const cut = [...pop.querySelectorAll('.item .r')].filter((r) => r.textContent && (r.getBoundingClientRect().right > p.right - 1 || r.scrollWidth > r.clientWidth + 1));
        return { right: Math.round(p.right), vw: document.documentElement.clientWidth, cut: cut.length };
      });
      expect(fit.right <= fit.vw && fit.cut === 0, 'listbox must fit the popup with sizes visible: ' + JSON.stringify(fit));
      await popup.click('.pop[role=listbox] .item:has-text("MP3 · 192 kbps · Deutsch - dubbed")');
      const before = files().length;
      await popup.click(card + ' .split .main');
      await waitFor(async () => {
        if (await popup.$(card + ' .err')) throw new Error('failed: ' + await popup.$eval(card + ' .err', (e) => e.textContent));
        return /Downloaded/.test(await popup.$eval(card, (c) => c.innerText).catch(() => ''));
      }, 90000, 'dubbed MP3 Downloaded');
      await waitFor(() => files().length > before, 10000, 'dubbed MP3 on disk');
      const newest = files().map((f) => path.join(dlDir, f)).sort((a, b) => fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs)[0];
      const r = spawnSync('ffprobe', ['-v', 'error', '-show_entries', 'stream=codec_name,codec_type', '-of', 'csv=p=0', newest]);
      expect(r.stdout.toString().trim() === 'mp3,audio', 'dubbed MP3 should hold only MP3 audio, got: ' + r.stdout.toString().trim());
      const { history } = await sw.evaluate(() => chrome.storage.local.get('history'));
      expect(/\.mp3$/.test(history[0].filename), 'dubbed MP3 saved as "' + history[0].filename + '"');
      await popup.close();
      await p.page.close();
    });
    await check('13. DASH pieces named like files (.m4v) get no FILE cards; the DASH card gets a frame', async () => {
      const d = await openPage('dashm4v.html');
      const popup = await openPopup(d.tabId);
      await popup.waitForSelector('.card:has(.badge.dash) .split .main', { timeout: 15000 });
      await new Promise((ok) => setTimeout(ok, 1000));
      const stored = await sw.evaluate(async (t) => (await chrome.storage.session.get('captures:' + t))['captures:' + t] || [], d.tabId);
      const pieces = stored.filter((e) => /\.m4v$/.test(e.url)).map((e) => e.url.split('/').pop());
      expect(pieces.length === 0, 'pieces kept as captures: ' + pieces.join(', '));
      const cards = (await popup.$$('.card')).length;
      expect(cards === 1, 'expected only the DASH card, got ' + cards);
      const img = '.card:has(.badge.dash) .thumb img.cover';
      await waitFor(async () => (await popup.$eval(img, (i) => i.src).catch(() => '')).startsWith('data:image/jpeg'), 30000, 'DASH card frame');
      const w = await popup.$eval(img, (i) => i.naturalWidth);
      expect(w === 240, 'DASH frame should be 240px wide, got ' + w);
      await popup.close();
      await d.page.close();
    });
    // ---- live recording ------------------------------------------------------
    const card = '.card:has(.badge.hls)';
    const newestFiles = (n) => files().map((f) => path.join(dlDir, f))
      .sort((a, b) => fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs).slice(0, n);
    const lastHistory = async () => (await sw.evaluate(() => chrome.storage.local.get('history'))).history[0];
    async function startRecording(popup, card = '.card:has(.badge.hls)') {
      // Every live.html is the same stream address: the card may still show the last recording.
      await popup.waitForSelector(card, { timeout: 20000 }).catch(() => {});
      const again = await popup.$(card + ' button.link-btn:text("Again")');
      if (again) await again.click();
      await popup.waitForSelector(card + ' .split .main:text("Record")', { timeout: 20000 })
        .catch(async (e) => { throw new Error(e.message.split('\n')[0] + ' — cards: ' + JSON.stringify(await popup.$$eval('.card', (cs) => cs.map((c) => c.innerText.replace(/\s+/g, ' '))))); });
      expect(/LIVE/.test(await popup.$eval(card + ' .thumb', (t) => t.innerText)), 'live card should show LIVE');
      await popup.click(card + ' .split .main');
      await waitFor(async () => /Recording/.test(await popup.$eval(card, (c) => c.innerText).catch(() => '')), 15000, '● Recording')
        .catch(async (e) => { throw new Error(e.message + ' — card: ' + (await popup.$eval(card, (c) => c.innerText.replace(/\s+/g, ' ')).catch(() => '?'))); });
    }
    async function recordedSeconds(popup, secs, card = '.card:has(.badge.hls)') {
      await waitFor(async () => {
        const m = /Recording (\d+):(\d+)/.exec(await popup.$eval(card, (c) => c.innerText).catch(() => ''));
        return m && Number(m[1]) * 60 + Number(m[2]) >= secs;
      }, 30000, secs + ' s recorded');
    }
    async function waitLiveSaved(since) {
      return waitFor(async () => {
        const h = await lastHistory();
        if (h && h.live && h.finishedAt > since && !h.ok) throw new Error('recording failed: ' + h.error);
        return h && h.live && h.finishedAt > since && h.ok ? h : null;
      }, 60000, 'recording saved');
    }

    await check('19. live stream: Record, Stop, one MP4 with video + audio starting at 0:00', async () => {
      const lp = await openPage('live.html');
      const popup = await openPopup(lp.tabId);
      const t0 = Date.now();
      const before = files().length;
      await startRecording(popup);
      await recordedSeconds(popup, 4);
      // The timer is bold and ticks a second at a time, never back.
      expect(await popup.$eval(card + ' .rec-time', (b) => getComputedStyle(b).fontWeight) === '700', 'timer is bold');
      const seen = [];
      for (let i = 0; i < 14; i++) {
        const [m, sec] = (await popup.$eval(card + ' .rec-time', (b) => b.textContent)).split(':').map(Number);
        if (seen[seen.length - 1] !== m * 60 + sec) seen.push(m * 60 + sec);
        await new Promise((r) => setTimeout(r, 250));
      }
      expect(seen.length >= 3 && seen.every((v, i) => i === 0 || v - seen[i - 1] === 1),
        'timer ticks one second at a time: ' + seen.join(','));
      const line = await popup.$eval(card + ' .prog-text', (t) => t.innerText);
      expect(/^● Recording \d+:\d\d( · [\d.]+ [KMG]?B)?$/.test(line), 'recording line: "' + line + '"');
      await popup.click(card + ' button:text("Stop")');
      // "Saving recording · 0:07": no red dot on it.
      const saving = await popup.waitForSelector(card + ' .prog-text.saving', { timeout: 3000 }).catch(() => null);
      if (saving) {
        expect(!(await saving.$('.rec-dot')), 'no red dot while saving');
        expect(/^Saving recording · \d+:\d\d/.test(await saving.innerText()), 'saving line: ' + await saving.innerText());
      }
      const h = await waitLiveSaved(t0);
      expect(!/\(part/.test(h.filename), 'one-part recording named "' + h.filename + '"');
      await waitFor(() => files().length > before, 10000, 'recording on disk');
      const [f] = newestFiles(1);
      const s = streams(f);
      expect(s.includes('video') && s.includes('audio'), 'expected video+audio, got ' + s.join(','));
      const start = Number(spawnSync('ffprobe', ['-v', 'error', '-show_entries', 'format=start_time', '-of', 'csv=p=0', f]).stdout.toString());
      expect(start < 0.5, 'recording should start at 0:00, starts at ' + start);
      await popup.close();
      await lp.page.close();
    });

    await check('20. the stream ending saves the recording on its own', async () => {
      const lp = await openPage('live.html');
      const popup = await openPopup(lp.tabId);
      const t0 = Date.now();
      await startRecording(popup);
      await recordedSeconds(popup, 2);
      await lp.page.evaluate(() => fetch('live-end?id=' + window.liveId));
      await waitLiveSaved(t0);
      await popup.close();
      await lp.page.close();
    });

    await check('21. a part limit saves the recording in parts', async () => {
      await sw.evaluate(() => chrome.storage.local.set({ debugLivePartLimits: { seconds: 4 } }));
      try {
        const lp = await openPage('live.html');
        const popup = await openPopup(lp.tabId);
        const t0 = Date.now();
        const before = files().length;
        await startRecording(popup);
        await waitFor(async () => /part 2/.test(await popup.$eval(card, (c) => c.innerText).catch(() => '')), 30000, 'part 2');
        await recordedSeconds(popup, 7); // part 2 holds pieces too
        await popup.click(card + ' button:text("Stop")');
        const h = await waitLiveSaved(t0);
        expect(/ \(part \d+\)\.mp4$/.test(h.filename), 'last part saved as ' + h.filename);
        await waitFor(() => files().length >= before + 2, 10000, 'two part files');
        for (const f of newestFiles(files().length - before)) {
          const s = streams(f);
          expect(s.includes('video'), path.basename(f) + ' has no video: ' + s.join(','));
        }
        await popup.close();
        await lp.page.close();
      } finally {
        await sw.evaluate(() => chrome.storage.local.remove('debugLivePartLimits'));
      }
    });

    await check('23. live DASH: Record, Stop, one MP4 with video + audio', async () => {
      const dcard = '.card:has(.badge.dash)';
      const lp = await openPage('livedash.html');
      const popup = await openPopup(lp.tabId);
      const t0 = Date.now();
      const before = files().length;
      await startRecording(popup, dcard);
      await recordedSeconds(popup, 4, dcard);
      await popup.click(dcard + ' button:text("Stop")');
      const h = await waitLiveSaved(t0);
      expect(/\.mp4$/.test(h.filename), 'saved as ' + h.filename);
      await waitFor(() => files().length > before, 10000, 'recording on disk');
      const s = streams(newestFiles(1)[0]);
      expect(s.includes('video') && s.includes('audio'), 'expected video+audio, got ' + s.join(','));
      await popup.close();
      await lp.page.close();
    });

    await check('24. Record as MP3 saves a live stream as an MP3', async () => {
      const lp = await openPage('live.html');
      const popup = await openPopup(lp.tabId);
      const t0 = Date.now();
      const before = files().length;
      await popup.waitForSelector(card, { timeout: 20000 }).catch(() => {});
      const again = await popup.$(card + ' button.link-btn:text("Again")');
      if (again) await again.click();
      await popup.waitForSelector(card + ' .split .more', { timeout: 20000 });
      await popup.click(card + ' .split .more');
      await popup.click('.pop[role=menu] .item:has-text("Record as MP3")');
      await recordedSeconds(popup, 4);
      await popup.click(card + ' button:text("Stop")');
      const h = await waitLiveSaved(t0);
      expect(/\.mp3$/.test(h.filename), 'saved as ' + h.filename);
      await waitFor(() => files().length > before, 10000, 'MP3 on disk');
      const f = newestFiles(1)[0];
      const codec = spawnSync('ffprobe', ['-v', 'error', '-show_entries', 'stream=codec_name', '-of', 'csv=p=0', f]).stdout.toString().trim();
      expect(codec === 'mp3', 'expected one MP3 track, got ' + codec);
      await popup.close();
      await lp.page.close();
    });

    await check('22. a stream download finishes while a recording runs', async () => {
      const lp = await openPage('live.html');
      const lpop = await openPopup(lp.tabId);
      const t0 = Date.now();
      await startRecording(lpop);
      const vod = await openPage('index.html?during-recording'); // its own tab: earlier cases changed the first one
      const popup = await openPopup(vod.tabId);
      await readyToDownload(popup).catch(async (e) => { throw new Error(e.message.split('\n')[0] + ' — cards: ' + JSON.stringify(await popup.$$eval('.card', (cs) => cs.map((c) => c.innerText.replace(/\s+/g, ' '))))); });
      await popup.click('.card .split .main');
      await waitFor(async () => /Downloaded/.test(await cardText(popup)), 60000, 'stream download while recording');
      expect(/Recording/.test(await lpop.$eval(card, (c) => c.innerText)), 'recording should still run');
      await lpop.click(card + ' button:text("Stop")');
      await waitLiveSaved(t0);
      await popup.close();
      await vod.page.close();
      await lpop.close();
      await lp.page.close();
    });
  } finally {
    await ctx.close();
    server.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  }

  const failed = results.filter(([, ok]) => !ok).length;
  console.log(`\n${results.length - failed}/${results.length} passed`);
  process.exit(failed ? 1 : 0);
})().catch((err) => { console.error(err); process.exit(1); });
