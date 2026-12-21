// e2e Cases 14, 16: hiding a card, revealing it, hiding it again.

module.exports = (env) => {
  const { check, expect, openPage, openPopup, waitFor } = env;
  return {
    '14': () => check('14. a card hidden after "N hidden" was clicked still hides', async () => {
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
    }),
    '16': () => check('16. hiding works while downloads run: hide, reveal, hide again', async () => {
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
    }),
  };
};
