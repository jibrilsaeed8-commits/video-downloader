// e2e Cases 12, 13: DASH streams.
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

module.exports = (env) => {
  const { check, expect, streams, sw, files, dlDir, openPage, openPopup, waitFor } = env;
  return {
    '12': () => check('12. DASH: qualities listed, MP4 with video + audio, MP3', async () => {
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
    }),
    '13': () => check('13. DASH pieces named like files (.m4v) get no FILE cards; the DASH card gets a frame', async () => {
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
    }),
  };
};
