// e2e Case 27: a page title the browser would refuse as a file name.

module.exports = (env) => {
  const { check, expect, sw, openPage, openPopup, waitFor } = env;
  return {
    '27': () => check('27. a long, hostile title still names a direct file and a stream', async () => {
      const p = await openPage('names.html');
      const popup = await openPopup(p.tabId);
      const known = await sw.evaluate(async () => (await chrome.downloads.search({})).map((d) => d.id));
      for (const kind of ['file', 'hls']) {
        const card = `.card:has(.badge.${kind})`;
        await popup.waitForSelector(card + ' .split .main', { timeout: 15000 });
        await popup.click(card + ' .split .main');
        const text = () => popup.$eval(card, (c) => c.innerText).catch(() => '');
        await waitFor(async () => /Downloaded|failed|Retry/i.test(await text()), 60000, kind + ' to end');
        expect(/Downloaded/.test(await text()), kind + ' card says "' + (await text()).replace(/\s+/g, ' ') + '"');

        const [item] = (await sw.evaluate(async () => (await chrome.downloads.search({}))
          .map((d) => ({ id: d.id, state: d.state, filename: d.filename })))).filter((d) => !known.includes(d.id));
        known.push(item.id);
        // Under Playwright, Chromium still checks the name asked for, but stores
        // the file under a random one, and its own record says so too. There,
        // take the name the browser accepted from the extension's history.
        const saved = item.filename.split(/[\\/]/).pop();
        const [{ filename: asked }] = await sw.evaluate(async () => (await chrome.storage.local.get('history')).history);
        const name = /^[0-9a-f-]{36}$/.test(saved) ? asked : saved;
        const shown = kind + ' saved as "' + name + '"';
        console.log('     ' + shown + ', ' + Buffer.byteLength(name) + ' bytes');
        expect(item.state === 'complete', shown + ', state ' + item.state);
        expect(/^_\.家族 👨👩👧👦 میخواهم 日本語の長い題名/.test(name), shown + ': the readable part of the title is gone');
        expect(/日本語[^_]*\.mp4$/.test(name), shown + ': no .mp4 at the end');
        expect(Buffer.byteLength(name) <= 244, shown + ': too long for Linux');
      }
      await popup.close();
      await p.page.close();
    }),
  };
};
