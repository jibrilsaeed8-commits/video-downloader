// e2e Cases 1, 2, 3, 3b: the master tab's download flow (shared tab; order matters).
const fs = require('fs');
const path = require('path');

module.exports = (env) => {
  const { check, expect, streams, files, dlDir, openPopup, readyToDownload, cardText, waitFor, master } = env;
  return {
    '1': () => check('1. separate-audio master: default 720p, MP4 with video + audio', async () => {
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
    }),
    '2': () => check('2. popup closed mid-download keeps progress', async () => {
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
    }),
    '3': () => check('3. clear list mid-download → Downloads strip, still completes', async () => {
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
    }),
    '3b': () => check('3b. Cancel button survives progress updates and stops the job', async () => {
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
    }),
  };
};
