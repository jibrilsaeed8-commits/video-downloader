/**
 * vdl-helper.mjs — the native messaging host: the extension asks it to
 * download one YouTube video with yt-dlp. One process serves one download;
 * the browser closing the pipe cancels it.
 *
 * It accepts only an 11-character video id, a quality from a fixed list and
 * youtube.com cookies. Nothing from the extension reaches the command line.
 * Cookies go into a private temp file that is deleted when yt-dlp ends.
 */

import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HEIGHTS = ['1080', '720', '480'];

export function ytdlpArgs({ videoId, quality }, { outDir, jar }) {
  if (!/^[\w-]{11}$/.test(videoId || '')) throw new Error('bad video id');
  const cap = HEIGHTS.includes(quality) ? `[height<=${quality}]` : '';
  return [
    '--ignore-config', '--no-playlist', '--newline', '--progress',
    '--progress-template', 'download:VDLP %(progress._percent_str)s',
    '--print', 'after_move:VDLF %(filepath)s',
    '-f', `bv*${cap}+ba/b${cap}`, '-S', 'res,ext:mp4:m4a', '--merge-output-format', 'mp4/mkv',
    '-P', outDir, '-o', '%(title).150B [%(id)s].%(ext)s',
    ...(jar ? ['--cookies', jar] : []),
    '--', `https://www.youtube.com/watch?v=${videoId}`,
  ];
}

/** yt-dlp fetches one caption track and nothing else. */
export function subtitleArgs({ videoId, lang, auto }, { outDir, jar }) {
  if (!/^[\w-]{11}$/.test(videoId || '')) throw new Error('bad video id');
  if (!/^[A-Za-z0-9-]{2,20}$/.test(lang || '')) throw new Error('bad language');
  return [
    '--ignore-config', '--no-playlist', '--newline', '--skip-download',
    auto === true ? '--write-auto-subs' : '--write-subs', '--sub-langs', lang, '--sub-format', 'vtt',
    '-P', outDir, '-o', '%(title).150B [%(id)s].%(ext)s',
    ...(jar ? ['--cookies', jar] : []),
    '--', `https://www.youtube.com/watch?v=${videoId}`,
  ];
}

/** Netscape cookie file for the youtube.com cookies the browser handed over. */
export function cookieFile(cookies) {
  const lines = ['# Netscape HTTP Cookie File'];
  for (const c of cookies) {
    const fields = [c.domain, String(c.domain).startsWith('.') ? 'TRUE' : 'FALSE', c.path,
      c.secure ? 'TRUE' : 'FALSE', String(Math.floor(c.expirationDate || 0)), c.name, c.value];
    if (!/(^|\.)youtube\.com$/.test(c.domain) || fields.some((f) => /[\t\r\n]/.test(f))) continue;
    lines.push((c.httpOnly ? '#HttpOnly_' : '') + fields.join('\t'));
  }
  return lines.join('\n') + '\n';
}

export function errorReason(text) {
  return /sign in|cookies/i.test(text) ? 'signin' : 'other';
}

// ---- the pipe --------------------------------------------------------------

function send(message) {
  const body = Buffer.from(JSON.stringify(message));
  const head = Buffer.alloc(4);
  head.writeUInt32LE(body.length);
  process.stdout.write(Buffer.concat([head, body]));
}

function readConfig() {
  const file = process.env.VDL_HELPER_CONFIG ||
    path.join(path.dirname(fileURLToPath(import.meta.url)), 'config.json');
  // Windows PowerShell 5 writes UTF-8 with a byte order mark.
  try { return JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '')); } catch { return {}; }
}

function eachLine(stream, fn) {
  let rest = '';
  stream.setEncoding('utf8');
  stream.on('data', (d) => {
    const lines = (rest + d).split(/\r?\n/);
    rest = lines.pop();
    lines.forEach(fn);
  });
  stream.on('end', () => { if (rest) fn(rest); });
}

function killTree(child) {
  if (process.platform === 'win32') spawnSync('taskkill', ['/pid', String(child.pid), '/T', '/F']);
  else try { process.kill(-child.pid, 'SIGTERM'); } catch { /* already gone */ }
}

function download(message) {
  const config = readConfig();
  const outDir = config.outDir || path.join(os.homedir(), 'Downloads');
  let jarDir = null;
  const cleanUp = () => { if (jarDir) fs.rmSync(jarDir, { recursive: true, force: true }); jarDir = null; };
  const end = (reply) => { cleanUp(); send(reply); process.stdin.destroy(); };
  const fail = (text, reason = errorReason(text)) => end({ type: 'error', reason, message: text });

  let child;
  const subtitles = message.type === 'subtitles';
  let file = null;
  let lastError = '';
  try {
    let jar = null;
    if (Array.isArray(message.cookies)) {
      jarDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vdl-cookies-'));
      jar = path.join(jarDir, 'cookies.txt');
      fs.writeFileSync(jar, cookieFile(message.cookies), { mode: 0o600 });
    }
    const [command, ...first] = config.ytdlp || ['yt-dlp'];
    child = spawn(command, [...first, ...(subtitles ? subtitleArgs : ytdlpArgs)(message, { outDir, jar })], {
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
      detached: process.platform !== 'win32', // its own group, so ffmpeg dies with it
      env: { ...process.env, PYTHONIOENCODING: 'utf-8' },
    });
  } catch (err) {
    fail(err.message, 'other');
    return null;
  }

  eachLine(child.stdout, (line) => {
    const written = subtitles && /Writing video (?:automatic )?(?:subtitles|captions) to: (.+)$/.exec(line);
    if (written) file = written[1];
    else if (line.startsWith('VDLF ')) file = line.slice(5);
    else if (line.startsWith('VDLP ')) {
      const percent = parseFloat(line.slice(5));
      if (Number.isFinite(percent)) send({ type: 'progress', percent });
    }
  });
  eachLine(child.stderr, (line) => { if (line.startsWith('ERROR:')) lastError = line.slice(6).trim(); });
  child.on('error', (err) => {
    child = null;
    fail(err.code === 'ENOENT' ? 'yt-dlp was not found. Run the helper setup again.' : err.message, 'other');
  });
  child.on('close', (code) => {
    if (!child) return;
    child = null;
    if (code === 0 && subtitles && !file) fail('YouTube gave no subtitles for that language.', 'other');
    else if (code === 0) end({ type: 'done', file });
    else fail(lastError || `yt-dlp stopped with code ${code}`);
  });

  return () => {
    if (child) killTree(child);
    child = null;
    cleanUp();
  };
}

function main() {
  let buf = Buffer.alloc(0);
  let cancel = null;
  let started = false;
  process.stdin.on('data', (d) => {
    buf = Buffer.concat([buf, d]);
    if (started || buf.length < 4 || buf.length < 4 + buf.readUInt32LE(0)) return;
    started = true;
    const message = JSON.parse(buf.subarray(4, 4 + buf.readUInt32LE(0)).toString());
    if (message.type === 'download' || message.type === 'subtitles') cancel = download(message);
    else process.stdin.destroy();
  });
  process.stdin.on('end', () => { if (cancel) cancel(); });
  process.on('SIGTERM', () => { if (cancel) cancel(); process.exit(0); });
}

if (process.argv[1] && fs.realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) main();
