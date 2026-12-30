import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { spawn } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ytdlpArgs, cookieFile, errorReason } from '../helper/vdl-helper.mjs';

const ID = 'abcdefghijk';
const HOST = fileURLToPath(new URL('../helper/vdl-helper.mjs', import.meta.url));

test('the address is built from the video id alone, after "--"', () => {
  const args = ytdlpArgs({ videoId: ID, quality: '720' }, { outDir: '/out' });
  assert.deepEqual(args.slice(-2), ['--', 'https://www.youtube.com/watch?v=' + ID]);
  assert.equal(args[args.indexOf('-f') + 1], 'bv*[height<=720]+ba/b[height<=720]');
  assert.ok(args.includes('--ignore-config'));
  assert.ok(!args.includes('--cookies'));
});

test('anything but a video id and a known quality is refused or ignored', () => {
  assert.throws(() => ytdlpArgs({ videoId: '--exec=calc' }, { outDir: '/o' }), /video id/);
  const args = ytdlpArgs({ videoId: ID, quality: '--exec x' }, { outDir: '/o' });
  assert.equal(args[args.indexOf('-f') + 1], 'bv*+ba/b');
});

test('only youtube.com cookies with clean fields are written', () => {
  const text = cookieFile([
    { domain: '.youtube.com', path: '/', secure: true, httpOnly: true, expirationDate: 1900000000.5, name: 'A', value: '1' },
    { domain: '.evil.test', path: '/', name: 'B', value: '2' },
    { domain: '.youtube.com', path: '/', name: 'C', value: 'x\n.evil.test\tTRUE' },
  ]);
  assert.equal(text, '# Netscape HTTP Cookie File\n#HttpOnly_.youtube.com\tTRUE\t/\tTRUE\t1900000000\tA\t1\n');
});

test('the bot check is told apart from other failures', () => {
  assert.equal(errorReason("ERROR: [youtube] x: Sign in to confirm you're not a bot."), 'signin');
  assert.equal(errorReason('ERROR: Video unavailable'), 'other');
});

// Run the real host with a stand-in yt-dlp (a node script), speaking the
// browser's protocol: 4-byte length, then JSON.
function runHost(fakeBody, message) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vdl-helper-'));
  const fake = path.join(dir, 'fake.cjs');
  fs.writeFileSync(fake, fakeBody);
  fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify({ ytdlp: [process.execPath, fake], outDir: dir }));
  const child = spawn(process.execPath, [HOST], { env: { ...process.env, VDL_HELPER_CONFIG: path.join(dir, 'config.json') } });
  const body = Buffer.from(JSON.stringify(message));
  const head = Buffer.alloc(4);
  head.writeUInt32LE(body.length);
  child.stdin.write(Buffer.concat([head, body]));
  return new Promise((resolve) => {
    let buf = Buffer.alloc(0);
    const out = [];
    child.stdout.on('data', (d) => {
      buf = Buffer.concat([buf, d]);
      while (buf.length >= 4 && buf.length >= 4 + buf.readUInt32LE(0)) {
        const n = buf.readUInt32LE(0);
        out.push(JSON.parse(buf.subarray(4, 4 + n).toString()));
        buf = buf.subarray(4 + n);
      }
    });
    child.on('close', () => { fs.rmSync(dir, { recursive: true, force: true }); resolve(out); });
  });
}

test('host: reports progress and the saved file, then removes the cookie file', async () => {
  const fake = `
    const fs = require('fs'); const a = process.argv;
    const jar = a[a.indexOf('--cookies') + 1];
    console.log('VDLP  42.5%');
    console.log('VDLF ' + jar + '|' + fs.existsSync(jar));`;
  const out = await runHost(fake, { type: 'download', videoId: ID, cookies: [{ domain: '.youtube.com', path: '/', name: 'A', value: '1' }] });
  assert.deepEqual(out[0], { type: 'progress', percent: 42.5 });
  const [jar, existed] = out[1].file.split('|');
  assert.equal(out[1].type, 'done');
  assert.equal(existed, 'true');
  assert.equal(fs.existsSync(jar), false);
});

test('host: a failure carries yt-dlp\'s last error line', async () => {
  const fake = `console.error("ERROR: [youtube] x: Sign in to confirm you're not a bot."); process.exit(1);`;
  const out = await runHost(fake, { type: 'download', videoId: ID });
  assert.deepEqual(out, [{ type: 'error', reason: 'signin', message: "[youtube] x: Sign in to confirm you're not a bot." }]);
});

test('subtitles: only the track is asked for, never the video', async () => {
  const { subtitleArgs } = await import('../helper/vdl-helper.mjs');
  const args = subtitleArgs({ videoId: ID, lang: 'en', auto: true }, { outDir: '/o' });
  assert.ok(args.includes('--skip-download') && args.includes('--write-auto-subs'));
  assert.equal(args[args.indexOf('--sub-langs') + 1], 'en');
  assert.equal(args.at(-1), 'https://www.youtube.com/watch?v=' + ID);
  assert.ok(subtitleArgs({ videoId: ID, lang: 'fr' }, { outDir: '/o' }).includes('--write-subs'));
  assert.throws(() => subtitleArgs({ videoId: ID, lang: 'all,-x' }, { outDir: '/o' }), /language/);
});

test('host: a saved subtitle file is reported; none written is an error', async () => {
  const wrote = `console.log('[info] Writing video subtitles to: /d/v.en.vtt');`;
  assert.deepEqual(await runHost(wrote, { type: 'subtitles', videoId: ID, lang: 'en' }), [{ type: 'done', file: '/d/v.en.vtt' }]);
  const none = `console.log('[info] There are no subtitles for the requested languages');`;
  assert.deepEqual(await runHost(none, { type: 'subtitles', videoId: ID, lang: 'en' }),
    [{ type: 'error', reason: 'other', message: 'YouTube gave no subtitles for that language.' }]);
});
