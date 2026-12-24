// Build script: writes one folder and one store zip per browser from the same
// source. The source folder itself stays loadable unpacked in Chrome.
//
//   node scripts/build.mjs              (every target)
//   node scripts/build.mjs edge opera   (only those)
//
// Output: dist/<browser>/ (load it unpacked) and
// dist/video-downloader-<browser>-<version>.zip (upload it to the store).
// No npm dependencies: the zip writer below uses node:zlib only.

import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath, pathToFileURL } from 'node:url';

/**
 * The oldest Node that runs everything here: zlib.crc32 (used below), the file
 * pattern in `npm test`, and the global WebSocket of the Firefox e2e run.
 * package.json's "engines" says the same.
 */
export const MIN_NODE = '22.2';

/** What to tell someone whose Node (a version like "18.19.1") is too old, or ''. */
export function nodeProblem(version) {
  const [major, minor] = version.split('.').map(Number);
  const [minMajor, minMinor] = MIN_NODE.split('.').map(Number);
  if (major > minMajor || (major === minMajor && minor >= minMinor)) return '';
  return `This needs Node ${MIN_NODE} or newer, and this is Node ${version}. Linux distributions often ship an older one: see https://nodejs.org/en/download`;
}

// Runs before anything else. The imports above load on every Node with ES
// modules; keep it so (import { crc32 } from 'node:zlib' would fail first, with
// a message that doesn't say why).
const tooOld = nodeProblem(process.versions.node);
if (tooOld) { console.error(tooOld); process.exit(1); }

/** Browsers this script builds for. */
export const TARGETS = ['chrome', 'edge', 'opera', 'firefox'];

/** The Firefox add-on id (gecko id). The e2e harness uses it too. */
export const GECKO_ID = 'video-downloader@extension';

/** Top-level folders and files that make up the extension; everything else is dev-only. */
const SHIP_DIRS = ['background', 'content', 'offscreen', 'popup', 'icons', 'vendor'];
const SHIP_FILES = ['manifest.json', 'LICENSE'];

/**
 * The manifest for one browser, as a new object. Chrome, Edge and Opera are all
 * Chromium and read the same keys, so they get the source manifest unchanged.
 * Firefox runs the same background module in its own event page,
 * background/background.html (it has no extension service workers), has no offscreen API (background/offscreen-host.js
 * uses an iframe there instead), and needs its gecko settings: the add-on id,
 * Firefox 128 for MAIN-world content scripts, and the data-collection statement
 * addons.mozilla.org asks for.
 */
export function manifestFor(base, target) {
  if (!TARGETS.includes(target)) throw new Error('unknown browser: ' + target);
  const m = structuredClone(base);
  if (target !== 'firefox') return m;
  m.background = { page: 'background/background.html' };
  if (m.permissions) m.permissions = m.permissions.filter((p) => p !== 'offscreen');
  delete m.minimum_chrome_version;
  m.browser_specific_settings = {
    gecko: { id: GECKO_ID, strict_min_version: '128.0', data_collection_permissions: { required: ['none'] } },
  };
  return m;
}

/** The paths (relative, with "/") that ship, sorted, from a list of all paths. */
export function shipList(paths) {
  return paths.filter((p) => SHIP_FILES.includes(p) || SHIP_DIRS.includes(p.split('/')[0])).sort();
}

/**
 * A zip archive (deflate) holding the given entries, as a Buffer. Every entry
 * gets the same timestamp (1980-01-01), so the same files give the same zip.
 * @param {{ name: string, data: Buffer }[]} entries
 */
export function zip(entries) {
  const DOS_DATE = (0 << 9) | (1 << 5) | 1; // 1980-01-01
  const locals = [];
  const centrals = [];
  let offset = 0;
  for (const { name, data } of entries) {
    const nameBuf = Buffer.from(name, 'utf8');
    const packed = zlib.deflateRawSync(data, { level: 9 });
    const crc = zlib.crc32(data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4); // version needed
    local.writeUInt16LE(0x0800, 6); // UTF-8 names
    local.writeUInt16LE(8, 8); // deflate
    local.writeUInt16LE(0, 10); // time
    local.writeUInt16LE(DOS_DATE, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(packed.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    local.writeUInt16LE(0, 28);
    locals.push(local, nameBuf, packed);

    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4); // made by
    central.writeUInt16LE(20, 6); // version needed
    central.writeUInt16LE(0x0800, 8);
    central.writeUInt16LE(8, 10);
    central.writeUInt16LE(0, 12);
    central.writeUInt16LE(DOS_DATE, 14);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(packed.length, 20);
    central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(nameBuf.length, 28);
    central.writeUInt32LE(offset, 42);
    centrals.push(central, nameBuf);
    offset += 30 + nameBuf.length + packed.length;
  }
  const dir = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(dir.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, dir, end]);
}

/** The files of the extension under root that ship, as sorted "/" paths. */
export function shipFiles(root) {
  return shipList(listFiles(root));
}

/** Every file under root whose top-level folder or name may ship, as "/" paths. */
function listFiles(root) {
  const out = [];
  const walk = (rel) => {
    for (const ent of fs.readdirSync(path.join(root, rel), { withFileTypes: true })) {
      const p = rel ? rel + '/' + ent.name : ent.name;
      if (ent.isDirectory()) { if (rel || SHIP_DIRS.includes(ent.name)) walk(p); } else out.push(p);
    }
  };
  walk('');
  return out;
}

function build(root, targets) {
  const base = JSON.parse(fs.readFileSync(path.join(root, 'manifest.json'), 'utf8'));
  const files = shipFiles(root);
  if (!files.some((f) => f.endsWith('ffmpeg-core.wasm'))) {
    throw new Error('vendor/ffmpeg/ffmpeg-core.wasm is missing: see vendor/ffmpeg/README.md');
  }
  for (const target of targets) {
    const outDir = path.join(root, 'dist', target);
    fs.rmSync(outDir, { recursive: true, force: true });
    const entries = files.map((name) => ({
      name,
      data: name === 'manifest.json'
        ? Buffer.from(JSON.stringify(manifestFor(base, target), null, 2) + '\n')
        : fs.readFileSync(path.join(root, name)),
    }));
    for (const { name, data } of entries) {
      fs.mkdirSync(path.dirname(path.join(outDir, name)), { recursive: true });
      fs.writeFileSync(path.join(outDir, name), data);
    }
    const zipPath = path.join(root, 'dist', `video-downloader-${target}-${base.version}.zip`);
    fs.writeFileSync(zipPath, zip(entries));
    console.log(`${target}: ${entries.length} files, dist/${target}/, ${path.relative(root, zipPath).replace(/\\/g, '/')}`);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const asked = process.argv.slice(2);
  for (const t of asked) if (!TARGETS.includes(t)) { console.error('unknown browser: ' + t); process.exit(1); }
  build(root, asked.length ? asked : TARGETS);
}
