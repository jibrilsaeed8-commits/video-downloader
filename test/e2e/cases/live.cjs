// e2e Cases 19, 20, 21, 22, 23, 24: live recording.
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

module.exports = (env) => {
  const { check, expect, streams, sw, files, dlDir, openPage, openPopup, readyToDownload, cardText, waitFor } = env;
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

  return {
    '19': () => check('19. live stream: Record, Stop, one MP4 with video + audio starting at 0:00', async () => {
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
    }),
    '20': () => check('20. the stream ending saves the recording on its own', async () => {
      const lp = await openPage('live.html');
      const popup = await openPopup(lp.tabId);
      const t0 = Date.now();
      await startRecording(popup);
      await recordedSeconds(popup, 2);
      await lp.page.evaluate(() => fetch('live-end?id=' + window.liveId));
      await waitLiveSaved(t0);
      await popup.close();
      await lp.page.close();
    }),
    '21': () => check('21. a part limit saves the recording in parts', async () => {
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
    }),
    '23': () => check('23. live DASH: Record, Stop, one MP4 with video + audio', async () => {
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
    }),
    '24': () => check('24. Record as MP3 saves a live stream as an MP3', async () => {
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
    }),
    '22': () => check('22. a stream download finishes while a recording runs', async () => {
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
    }),
  };
};
