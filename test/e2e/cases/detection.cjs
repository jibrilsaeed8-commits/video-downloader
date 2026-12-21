// e2e Cases 4, 5, 6, 7, 8, 11, 17: what gets a card, a locked card, or none.

module.exports = (env) => {
  const { check, expect, sw, files, openPage, openPopup, waitFor, master } = env;
  return {
    '4': () => check('4. all-ciphered source renders as a locked card', async () => {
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
    }),
    '5': () => check('5. junk filter hides a 5 s clip, "1 hidden" shown', async () => {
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
    }),
    '6': () => check('6. Force detection re-probes a stream that failed', async () => {
      const flaky = await openPage('flaky.html');
      await flaky.page.waitForTimeout(800);
      const popup = await openPopup(flaky.tabId);
      await popup.waitForSelector('#view-nodetect:not([hidden]) .btn.primary', { timeout: 5000 });
      expect((await popup.$$('.card')).length === 0, 'failed probe should not show a card yet');
      await popup.click('#view-nodetect .btn.primary');
      await popup.waitForSelector('.card .split .main', { timeout: 10000 });
      await popup.close();
      await flaky.page.close();
    }),
    '7': () => check('7. CDN that needs the page Referer: one merged HLS card + MP4 file both download', async () => {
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
    }),
    '8': () => check('8. a ".mp4" link that serves a web page gets no card', async () => {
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
    }),
    '11': () => check('11. qualities named in the page script join the stream card', async () => {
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
    }),
    '17': () => check('17. UI sounds played through <audio> get no FILE cards', async () => {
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
    }),
  };
};
