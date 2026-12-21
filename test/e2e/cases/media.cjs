// e2e Cases 9, 10, 18, 25, 26: MP3 downloads, preview frames, MOV and fMP4 files.
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

module.exports = (env) => {
  const { check, expect, streams, sw, files, dlDir, openPage, openPopup, readyToDownload, cardText, waitFor } = env;
  return {
    '9': () => check('9. MP3: picked from the stream list, and "Download as MP3" on a file', async () => {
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
    }),
    '10': () => check('10. cards with no site preview get a frame of the video (file + HLS)', async () => {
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
    }),
    '25': () => check('25. MOV files: a preview frame even with the index at the end or ProRes; the quality shows', async () => {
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
    }),
    '26': () => check('26. one fMP4 playlist with no master: its quality shows, no MP3 rows without sound, and it downloads', async () => {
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
    }),
    '18': () => check('18. a dubbed audio track is an MP3 row (no M4A), fits the popup, and downloads as MP3', async () => {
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
    }),
  };
};
