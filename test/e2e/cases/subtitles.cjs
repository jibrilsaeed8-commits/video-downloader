// e2e Case 28: a stream's subtitle track, saved as one file.

const fs = require('node:fs');

module.exports = (env) => {
  const { check, expect, sw, openPage, openPopup, waitFor } = env;
  return {
    '28': () => check('28. subtitle pieces are saved as one .vtt', async () => {
      const p = await openPage('subs.html');
      const popup = await openPopup(p.tabId);
      const search = () => sw.evaluate(async () => (await chrome.downloads.search({}))
        .map((d) => ({ id: d.id, state: d.state, filename: d.filename })));
      const known = (await search()).map((d) => d.id);
      await popup.waitForSelector('.card .sub-line button', { timeout: 15000 });
      await popup.click('.card .sub-line button');
      const text = () => popup.$eval('.card', (c) => c.innerText.replace(/\s+/g, ' ')).catch(() => '');
      await waitFor(async () => /Saved\.|refused|support|empty|large/.test(await text()), 20000, 'the save to end');
      expect(/Saved\./.test(await text()), 'card says "' + await text() + '"');
      const item = await waitFor(async () => (await search())
        .find((d) => !known.includes(d.id) && d.state === 'complete'), 20000, 'the download to complete');
      const vtt = fs.readFileSync(item.filename, 'utf8');
      expect(vtt.startsWith('WEBVTT') && vtt.includes('First line') && vtt.includes('Last line é'), 'file: ' + vtt);
      expect(vtt.split('Across').length === 2, 'the shared cue appears once: ' + vtt);
    }),
  };
};
