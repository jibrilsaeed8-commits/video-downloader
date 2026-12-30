// HLS test fixture: generated with ffmpeg into a temp dir (cached between
// runs) and served on 127.0.0.1:8765. Dev-only.
//
//   /index.html     fetches master.m3u8: 2 video variants (360p, 720p, both
//                   video-only codecs) + a separate audio rendition, 30 s
//   /short.html     fetches short.m3u8: a 5 s media playlist (junk filter)
//   /flaky.html     fetches flaky.m3u8, which fails twice then works
//                   (Force detection re-probes it)
//   /nonvideo.html  a <video> whose ".mp4" address serves a web page (no card
//                   for it) next to a real stream
//   /strict.html    like sites whose CDN wants the page's Referer: everything
//                   under /strict/ answers 412 without it. Two one-quality
//                   masters (360p, 720p - one card) and a <video> MP4 file.
//   /multiq.html    fetches only m720.m3u8; its inline script names (JSON-
//                   escaped) m360, m720 and short (5 s): one card, 360 + 720
//   /dash.html      fetches stream.mpd: MPEG-DASH, 30 s, video 360p + 720p and
//                   AAC audio (SegmentTemplate + SegmentTimeline, fMP4 pieces)
//   /live.html      a live stream: livem.m3u8?id=… (360p + separate audio)
//                   whose 3-piece window advances one 2 s piece every 2 s from
//                   the first request for that id; /live-end?id=… ends it
//   /livedash.html  the DASH stream played live: livedash.mpd?id=… is dynamic
//                   (numbered template, manifest clock) until its 15 pieces
//                   have played or /live-end?id=… ends it, then static
//   /mov.html       two QuickTime files as most cameras write them: H.264 720p
//                   with its index after the media data (40 s, over 4 MB), and
//                   ProRes (25 s), which a browser can't decode. Served with Range.
//   /vertical.html  one fMP4 playlist with no master, like short-clip sites
//                   serve: portrait 360x640, 25 s, no sound, every piece a byte
//                   range of one .m4s file (init at its start). Served with Range.
//   /names.html     a <video> MP4 file and a stream under one title made of
//                   what file systems and browsers refuse (HOSTILE_TITLE)
//   segments (*.ts) are delayed by SEGMENT_DELAY_MS so a download takes
//   a couple of seconds (time to close the popup / clear the list).

const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const PORT = 8765;
const SEGMENT_DELAY_MS = 150;
const DIR = path.join(os.tmpdir(), 'vdl-e2e-fixture-v15');
/**
 * A leading dot, a family emoji held together by invisible joiners, Persian
 * with its half-space, and far more than 255 bytes of Japanese.
 */
const HOSTILE_TITLE = '.家族 👨\u200d👩\u200d👧\u200d👦 می\u200cخواهم ' + '日本語の長い題名'.repeat(15);
const STRICT_REFERER = 'http://127.0.0.1:' + PORT + '/';

function ff(args) {
  const r = spawnSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', ...args], { cwd: DIR });
  if (r.status !== 0) throw new Error('ffmpeg failed: ' + (r.stderr || '').toString());
}

function hls(input, seconds, codec, prefix, playlist, extra = []) {
  ff(['-f', 'lavfi', '-i', input, '-t', String(seconds), ...codec, ...extra,
    '-f', 'hls', '-hls_time', '2', '-hls_playlist_type', 'vod',
    '-hls_segment_filename', prefix + '_%03d.ts', playlist]);
}

function build() {
  if (fs.existsSync(path.join(DIR, 'DONE'))) return;
  fs.mkdirSync(DIR, { recursive: true });
  const x264 = ['-c:v', 'libx264', '-preset', 'ultrafast', '-g', '50', '-pix_fmt', 'yuv420p', '-an'];
  hls('testsrc=size=640x360:rate=25', 30, x264, 'v360', 'v360.m3u8');
  hls('testsrc=size=1280x720:rate=25', 30, x264, 'v720', 'v720.m3u8');
  hls('sine=frequency=440:sample_rate=44100', 30, ['-c:a', 'aac', '-b:a', '96k'], 'aud', 'audio.m3u8');
  hls('testsrc=size=320x180:rate=25', 5, x264, 'short', 'short.m3u8');
  fs.copyFileSync(path.join(DIR, 'v360.m3u8'), path.join(DIR, 'flaky.m3u8'));
  ff(['-f', 'lavfi', '-i', 'testsrc=size=640x360:rate=25', '-f', 'lavfi', '-i', 'sine=frequency=330:sample_rate=44100',
    '-t', '30', '-c:v', 'libx264', '-preset', 'ultrafast', '-b:v', '1M', '-pix_fmt', 'yuv420p', '-c:a', 'aac',
    '-movflags', '+faststart', 'clip.mp4']);
  ff(['-f', 'lavfi', '-i', 'testsrc=size=1280x720:rate=25', '-f', 'lavfi', '-i', 'sine=frequency=330:sample_rate=44100',
    '-t', '40', '-c:v', 'libx264', '-preset', 'ultrafast', '-b:v', '3M', '-pix_fmt', 'yuv420p', '-c:a', 'aac', 'clipend.mov']);
  ff(['-f', 'lavfi', '-i', 'testsrc=size=320x180:rate=25', '-f', 'lavfi', '-i', 'sine=frequency=330:sample_rate=44100',
    '-t', '25', '-c:v', 'prores', '-c:a', 'pcm_s16le', 'prores.mov']);
  // vertical.m3u8: one file holding the init and every piece, as byte ranges.
  ff(['-f', 'lavfi', '-i', 'testsrc=size=360x640:rate=25', '-t', '25', ...x264,
    '-f', 'hls', '-hls_time', '2', '-hls_playlist_type', 'vod', '-hls_segment_type', 'fmp4',
    '-hls_flags', 'single_file', '-hls_segment_filename', 'vertical.m4s', 'vertical.m3u8']);
  for (const [name, res, bw, media] of [['m360', '640x360', 900000, 'v360.m3u8'], ['m720', '1280x720', 2500000, 'v720.m3u8']]) {
    fs.writeFileSync(path.join(DIR, name + '.m3u8'), [
      '#EXTM3U',
      '#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="aud",NAME="English",DEFAULT=YES,URI="audio.m3u8"',
      `#EXT-X-STREAM-INF:BANDWIDTH=${bw},RESOLUTION=${res},CODECS="avc1.42c01e,mp4a.40.2",AUDIO="aud"`,
      media,
    ].join('\n') + '\n');
  }
  fs.writeFileSync(path.join(DIR, 'master.m3u8'), [
    '#EXTM3U',
    '#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="aud",NAME="English",DEFAULT=YES,URI="audio.m3u8"',
    '#EXT-X-STREAM-INF:BANDWIDTH=900000,RESOLUTION=640x360,CODECS="avc1.42c01e",AUDIO="aud"',
    'v360.m3u8',
    '#EXT-X-STREAM-INF:BANDWIDTH=2500000,RESOLUTION=1280x720,CODECS="avc1.42c01f",AUDIO="aud"',
    'v720.m3u8',
  ].join('\n') + '\n');
  const page = (title, playlist) => `<!doctype html><title>${title}</title><p>${title}</p>
<script>fetch('${playlist}').then(r=>r.text()).finally(()=>{document.title='${title} loaded'});</script>`;
  fs.writeFileSync(path.join(DIR, 'index.html'), page('E2E Master', 'master.m3u8'));
  fs.writeFileSync(path.join(DIR, 'short.html'), page('E2E Short', 'short.m3u8'));
  fs.writeFileSync(path.join(DIR, 'vertical.html'), page('E2E Vertical', 'vertical.m3u8'));
  fs.writeFileSync(path.join(DIR, 'flaky.html'), page('E2E Flaky', 'flaky.m3u8'));
  fs.writeFileSync(path.join(DIR, 'nonvideo.html'), `<!doctype html><title>E2E NonVideo</title><p>E2E NonVideo</p>
<video src="watch.mp4" preload="metadata" muted></video>
<script>fetch('master.m3u8').then(r=>r.text()).finally(()=>{document.title='E2E NonVideo loaded'});</script>`);
  fs.writeFileSync(path.join(DIR, 'watch.mp4'), '<!doctype html><title>Not a video</title>' + 'x'.repeat(600 * 1024));
  fs.writeFileSync(path.join(DIR, 'strict.html'), `<!doctype html><title>E2E Strict</title><p>E2E Strict</p>
<video src="strict/clip.mp4" preload="metadata" muted></video>
<script>Promise.all(['strict/m360.m3u8','strict/m720.m3u8'].map(u=>fetch(u).then(r=>r.text())))
.finally(()=>{document.title='E2E Strict loaded'});</script>`);
  const named = ['m360', 'm720', 'short'].map((n) => `"http:\\/\\/127.0.0.1:${PORT}\\/${n}.m3u8"`).join(',');
  fs.writeFileSync(path.join(DIR, 'multiq.html'), `<!doctype html><title>E2E MultiQ</title><p>E2E MultiQ</p>
<script>var player = {"qualities":[${named}]};
fetch('m720.m3u8').then(r=>r.text()).finally(()=>{document.title='E2E MultiQ loaded'});</script>`);
  ff(['-f', 'lavfi', '-i', 'testsrc=size=1280x720:rate=25', '-f', 'lavfi', '-i', 'sine=frequency=550:sample_rate=44100',
    '-t', '30', '-map', '0:v', '-map', '0:v', '-map', '1:a',
    '-c:v', 'libx264', '-preset', 'ultrafast', '-g', '50', '-pix_fmt', 'yuv420p',
    '-s:v:0', '640x360', '-b:v:0', '600k', '-s:v:1', '1280x720', '-b:v:1', '1500k', '-c:a', 'aac', '-b:a', '96k',
    '-f', 'dash', '-seg_duration', '2', '-use_template', '1', '-use_timeline', '1',
    '-adaptation_sets', 'id=0,streams=v id=1,streams=a', 'stream.mpd']);
  fs.writeFileSync(path.join(DIR, 'dash.html'), page('E2E Dash', 'stream.mpd'));
  // The same stream with pieces named like whole files (.m4v), as some sites do.
  for (const f of fs.readdirSync(DIR).filter((n) => n.endsWith('.m4s'))) {
    fs.copyFileSync(path.join(DIR, f), path.join(DIR, f.replace(/\.m4s$/, '.m4v')));
  }
  fs.writeFileSync(path.join(DIR, 'm4v.mpd'), fs.readFileSync(path.join(DIR, 'stream.mpd'), 'utf8').replace(/\.m4s/g, '.m4v'));
  fs.writeFileSync(path.join(DIR, 'dashm4v.html'), `<!doctype html><title>E2E DashM4v</title><p>E2E DashM4v</p>
<script>const get = (u) => fetch(u).then((r) => r.arrayBuffer());
get('chunk-stream0-00001.m4v')
  .then(() => get('m4v.mpd'))
  .then(() => new Promise((ok) => setTimeout(ok, 1500)))
  .then(() => Promise.all(['init-stream0.m4v', 'chunk-stream0-00002.m4v', 'chunk-stream1-00002.m4v'].map(get)))
  .finally(() => { document.title = 'E2E DashM4v loaded'; });</script>`);
  // A page that plays UI sounds through <audio> (like YouTube's voice search) next to a real video.
  ff(['-f', 'lavfi', '-i', 'sine=frequency=880:sample_rate=44100', '-t', '0.3', '-c:a', 'libmp3lame', 'open.mp3']);
  fs.copyFileSync(path.join(DIR, 'open.mp3'), path.join(DIR, 'sound'));
  fs.writeFileSync(path.join(DIR, 'sounds.html'), `<!doctype html><title>E2E Sounds</title><p>E2E Sounds</p>
<video src="clip.mp4" preload="metadata" muted></video>
<script>for (const u of ['open.mp3', 'open.mp3?v=2', 'sound']) { const a = document.createElement('audio'); a.src = u; }
setTimeout(() => { document.title = 'E2E Sounds loaded'; }, 500);</script>`);
  // A stream with a dubbed audio track next to the default one.
  fs.writeFileSync(path.join(DIR, 'dub.m3u8'), [
    '#EXTM3U',
    '#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="aud",NAME="English",DEFAULT=YES,URI="audio.m3u8"',
    '#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="aud",NAME="Deutsch - dubbed",DEFAULT=NO,URI="audio.m3u8?lang=de"',
    '#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="aud",NAME="Português (Brasil) do Sul e do Norte - dubbed-auto",DEFAULT=NO,URI="audio.m3u8?lang=pt"',
    '#EXT-X-STREAM-INF:BANDWIDTH=900000,RESOLUTION=640x360,CODECS="avc1.42c01e,mp4a.40.2",AUDIO="aud"',
    'v360.m3u8',
  ].join('\n') + '\n');
  fs.writeFileSync(path.join(DIR, 'names.html'), `<!doctype html><meta charset="utf-8"><title>${HOSTILE_TITLE}</title>
<video src="clip.mp4" preload="metadata" muted></video>
<script>fetch('master.m3u8').then(r=>r.text()).finally(()=>{document.title+=' loaded'});</script>`);
  fs.writeFileSync(path.join(DIR, 'mov.html'), `<!doctype html><title>E2E Mov</title><p>E2E Mov</p>
<video src="clipend.mov" preload="metadata" muted></video><video src="prores.mov" preload="metadata" muted></video>
<script>document.title = 'E2E Mov loaded';</script>`);
  fs.writeFileSync(path.join(DIR, 'dub.html'), page('E2E Dub', 'dub.m3u8'));
  fs.writeFileSync(path.join(DIR, 'live.html'), `<!doctype html><title>E2E Live</title><p>E2E Live</p>
<script>window.liveId=Math.random().toString(36).slice(2);fetch('livem.m3u8?id='+liveId).then(r=>r.text()).finally(()=>{document.title='E2E Live loaded'});</script>`);
  // subs.html: a master with a subtitle track in two pieces; one cue spans both.
  const cue = (from, to, text) => `00:00:0${from}.000 --> 00:00:0${to}.000\n${text}\n`;
  fs.writeFileSync(path.join(DIR, 'subs.m3u8'), fs.readFileSync(path.join(DIR, 'master.m3u8'), 'utf8')
    .replace('#EXTM3U\n', '#EXTM3U\n#EXT-X-MEDIA:TYPE=SUBTITLES,GROUP-ID="s",NAME="English",LANGUAGE="en",URI="sub-en.m3u8"\n'));
  fs.writeFileSync(path.join(DIR, 'sub-en.m3u8'), '#EXTM3U\n#EXT-X-TARGETDURATION:4\n#EXTINF:4,\nsub-1.vtt\n#EXTINF:4,\nsub-2.vtt\n#EXT-X-ENDLIST\n');
  fs.writeFileSync(path.join(DIR, 'sub-1.vtt'), ['WEBVTT\n', cue(1, 2, 'First line'), cue(3, 5, 'Across')].join('\n'));
  fs.writeFileSync(path.join(DIR, 'sub-2.vtt'), ['WEBVTT\n', cue(3, 5, 'Across'), cue(6, 7, 'Last line é')].join('\n'));
  fs.writeFileSync(path.join(DIR, 'subs.html'), `<!doctype html><title>E2E Subs</title><p>E2E Subs</p>
<script>fetch('subs.m3u8').then(r=>r.text()).finally(()=>{document.title='E2E Subs loaded'});</script>`);
  // dashsubs.html: the DASH stream plus a TTML-in-MP4 track, as init + one piece.
  const stpp = fs.readFileSync(path.join(__dirname, '..', 'fixtures', 'subtitles-stpp.mp4'));
  const moof = stpp.indexOf('moof') - 4;
  fs.writeFileSync(path.join(DIR, 'st-init.mp4'), stpp.subarray(0, moof));
  fs.writeFileSync(path.join(DIR, 'st-1.m4s'), stpp.subarray(moof));
  fs.writeFileSync(path.join(DIR, 'dashsubs.mpd'), fs.readFileSync(path.join(DIR, 'stream.mpd'), 'utf8').replace('</Period>',
    '<AdaptationSet contentType="text" mimeType="application/mp4" codecs="stpp" lang="en">'
    + '<SegmentTemplate initialization="st-init.mp4" media="st-$Number$.m4s" duration="30" timescale="1"/>'
    + '<Representation id="st" bandwidth="1000"/></AdaptationSet></Period>'));
  fs.writeFileSync(path.join(DIR, 'dashsubs.html'), `<!doctype html><title>E2E DashSubs</title><p>E2E DashSubs</p>
<script>fetch('dashsubs.mpd').then(r=>r.text()).finally(()=>{document.title='E2E DashSubs loaded'});</script>`);
  fs.writeFileSync(path.join(DIR, 'DONE'), '');
}

/** Live playlists: one clock per id, started by its first request. */
const LIVE_PIECES = 15; // v360_000.ts … v360_014.ts, aud_000.ts … (2 s each)
const liveStart = new Map();
const liveEnded = new Set();
function livePlaylist(id, track) {
  if (!liveStart.has(id)) liveStart.set(id, Date.now());
  const newest = Math.min(LIVE_PIECES - 1, Math.floor((Date.now() - liveStart.get(id)) / 2000));
  const first = Math.max(0, newest - 2);
  const lines = ['#EXTM3U', '#EXT-X-VERSION:3', '#EXT-X-TARGETDURATION:2', '#EXT-X-MEDIA-SEQUENCE:' + first];
  for (let i = first; i <= newest; i++) lines.push('#EXTINF:2.000,', (track === 'a' ? 'aud_' : 'v360_') + String(i).padStart(3, '0') + '.ts');
  if (liveEnded.has(id) || newest === LIVE_PIECES - 1) lines.push('#EXT-X-ENDLIST');
  return lines.join('\n') + '\n';
}
function liveMaster(id) {
  if (!liveStart.has(id)) liveStart.set(id, Date.now());
  return ['#EXTM3U',
    `#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="aud",NAME="English",DEFAULT=YES,URI="live.m3u8?id=${id}&t=a"`,
    '#EXT-X-STREAM-INF:BANDWIDTH=900000,RESOLUTION=640x360,CODECS="avc1.42c01e,mp4a.40.2",AUDIO="aud"',
    `live.m3u8?id=${id}&t=v`].join('\n') + '\n';
}

/** A live DASH manifest over the DASH fixture's pieces, on the same clock as the live playlists. */
function liveDash(id) {
  if (!liveStart.has(id)) liveStart.set(id, Date.now());
  const start = liveStart.get(id);
  const ended = liveEnded.has(id) || Date.now() - start > LIVE_PIECES * 2000 + 4000;
  const head = ended ? 'type="static" mediaPresentationDuration="PT30S"'
    : `type="dynamic" availabilityStartTime="${new Date(start).toISOString()}" timeShiftBufferDepth="PT6S" minimumUpdatePeriod="PT2S"`;
  const tpl = (ts, d) => `<SegmentTemplate timescale="${ts}" duration="${d}" startNumber="1" `
    + 'initialization="init-stream$RepresentationID$.m4s" media="chunk-stream$RepresentationID$-$Number%05d$.m4s"/>';
  return `<?xml version="1.0"?>
<MPD xmlns="urn:mpeg:dash:schema:mpd:2011" ${head}><Period id="0" start="PT0S">
<AdaptationSet contentType="video" mimeType="video/mp4">${tpl(12800, 25600)}
<Representation id="0" codecs="avc1.42c01e" bandwidth="600000" width="640" height="360"/></AdaptationSet>
<AdaptationSet contentType="audio" mimeType="audio/mp4" lang="en">${tpl(44100, 88200)}
<Representation id="2" codecs="mp4a.40.2" bandwidth="96000"/></AdaptationSet>
</Period></MPD>`;
}

const LIVE_DASH_PAGE = `<!doctype html><title>E2E LiveDash</title><p>E2E LiveDash</p>
<script>window.liveId=Math.random().toString(36).slice(2);fetch('livedash.mpd?id='+liveId).then(r=>r.text()).finally(()=>{document.title='E2E LiveDash loaded'});</script>`;

const TYPES = {
  '.html': 'text/html', '.m3u8': 'application/vnd.apple.mpegurl', '.ts': 'video/mp2t', '.mp4': 'video/mp4',
  '.mpd': 'application/dash+xml', '.m4s': 'video/iso.segment', '.m4v': 'video/mp4', '.mp3': 'audio/mpeg',
  '.mov': 'video/quicktime',
  '.m4s': 'video/iso.segment',
};

function serve() {
  let flakyHits = 0;
  const server = http.createServer((req, res) => {
    const u = new URL(req.url, 'http://x');
    const name = decodeURIComponent(u.pathname).replace(/^\/+/, '') || 'index.html';
    if (name === 'livedash.html') {
      res.writeHead(200, { 'content-type': TYPES['.html'] });
      res.end(LIVE_DASH_PAGE);
      return;
    }
    if (name === 'livedash.mpd') {
      res.writeHead(200, { 'content-type': TYPES['.mpd'], 'cache-control': 'no-store' });
      res.end(liveDash(u.searchParams.get('id') || ''));
      return;
    }
    if (name === 'livem.m3u8' || name === 'live.m3u8' || name === 'live-end') {
      const id = u.searchParams.get('id') || '';
      if (name === 'live-end') liveEnded.add(id);
      const body = name === 'live-end' ? 'ok' : name === 'livem.m3u8' ? liveMaster(id) : livePlaylist(id, u.searchParams.get('t'));
      res.writeHead(200, { 'content-type': TYPES['.m3u8'], 'cache-control': 'no-store' });
      res.end(body);
      return;
    }
    const file = path.join(DIR, path.basename(name));
    if (name === 'flaky.m3u8' && ++flakyHits <= 2) { res.writeHead(503); res.end('busy'); return; }
    if (name.startsWith('strict/') && !String(req.headers.referer || '').startsWith(STRICT_REFERER)) {
      res.writeHead(412); res.end('referer required'); return;
    }
    if (!fs.existsSync(file)) { res.writeHead(404); res.end(); return; }
    const send = () => {
      res.writeHead(200, {
        'content-type': TYPES[path.extname(file)] || 'application/octet-stream',
        'content-length': fs.statSync(file).size,
      });
      fs.createReadStream(file).pipe(res);
    };
    if (name === 'sound') { // an audio file with no file ending
      res.writeHead(200, { 'content-type': 'audio/mpeg', 'content-length': fs.statSync(file).size });
      fs.createReadStream(file).pipe(res);
      return;
    }
    if (name === 'watch.mp4') { // a ".mp4" link that is really a web page
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'content-length': fs.statSync(file).size });
      fs.createReadStream(file).pipe(res);
      return;
    }
    const range = /^bytes=(\d+)-(\d*)$/.exec(req.headers.range || '');
    if ((file.endsWith('.mov') || file.endsWith('.m4s')) && range) { // Range answers, like real file servers
      const size = fs.statSync(file).size;
      const start = Number(range[1]);
      const end = Math.min(range[2] ? Number(range[2]) : size - 1, size - 1);
      if (start >= size) { res.writeHead(416, { 'content-range': 'bytes */' + size }); res.end(); return; }
      res.writeHead(206, {
        'content-type': TYPES[path.extname(file)], 'content-length': end - start + 1,
        'content-range': 'bytes ' + start + '-' + end + '/' + size, 'accept-ranges': 'bytes',
      });
      fs.createReadStream(file, { start, end }).pipe(res);
      return;
    }
    if (file.endsWith('.ts')) setTimeout(send, SEGMENT_DELAY_MS); else send();
  });
  return new Promise((resolve) => server.listen(PORT, '127.0.0.1', () => resolve(server)));
}

module.exports = { build, serve, PORT, DIR, HOSTILE_TITLE };
