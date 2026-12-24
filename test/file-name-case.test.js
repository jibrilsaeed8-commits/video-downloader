// Windows opens "Popup.js" when the file is called popup.js; Linux does not.
// This test compares every file name the code mentions, letter for letter, with
// the names in the folders, so a wrong capital fails on Windows too.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const EXTENSION_DIRS = ['background', 'content', 'offscreen', 'popup', 'icons', 'vendor'];
/** This file: the samples below are spelled wrong on purpose. */
const SELF = 'test/file-name-case.test.js';

/** Every file under root as "/" paths, node_modules, dist and hidden names left out. */
function listFiles(root) {
  const out = [];
  const walk = (rel) => {
    for (const ent of fs.readdirSync(path.join(root, rel), { withFileTypes: true })) {
      if (ent.name.startsWith('.') || ent.name === 'node_modules' || (!rel && ent.name === 'dist')) continue;
      const p = rel ? rel + '/' + ent.name : ent.name;
      if (ent.isDirectory()) walk(p); else out.push(p);
    }
  };
  walk('');
  return out;
}

const all = (text, re) => [...text.matchAll(re)].map((m) => m[1]);
const isLocal = (ref) => ref && !/^([a-z][a-z0-9+.-]*:|\/\/|#)/i.test(ref);

/**
 * The files one source file names, as paths from the root (".." resolved).
 * Relative ones start from the file's own folder; ones that start with a
 * folder of the extension, as chrome.runtime.getURL and the manifest take
 * them, start from the root.
 */
function references(file, text) {
  const relative = [];
  const fromRoot = [];
  if (/\.(js|mjs|cjs)$/.test(file)) {
    relative.push(
      ...all(text, /\bfrom\s*['"](\.[^'"]+)['"]/g),
      ...all(text, /\bimport\s*\(?\s*['"](\.[^'"]+)['"]/g),
      ...all(text, /\brequire\(\s*['"](\.[^'"]+)['"]/g),
      ...all(text, /\bnew URL\(\s*['"](\.[^'"]+)['"]\s*,\s*import\.meta\.url/g),
    );
    fromRoot.push(...all(text, new RegExp(`['"\`]/?((?:${EXTENSION_DIRS.join('|')})/[\\w./-]+\\.\\w+)(?:[?#][^'"\`]*)?['"\`]`, 'gi')));
  } else if (file.endsWith('.html')) {
    relative.push(...all(text, /\b(?:src|href)\s*=\s*["']([^"']+)["']/g).filter(isLocal));
  } else if (file.endsWith('.css')) {
    relative.push(...all(text, /\burl\(\s*["']?([^"')]+)["']?\s*\)/g).filter(isLocal), ...all(text, /@import\s+["']([^"']+)["']/g).filter(isLocal));
  } else if (file === 'manifest.json') {
    const walk = (v) => {
      if (typeof v === 'string') { if (/^[\w./-]+\.(js|css|html|png|svg|json|wasm)$/.test(v)) fromRoot.push(v); }
      else if (v && typeof v === 'object') Object.values(v).forEach(walk);
    };
    walk(JSON.parse(text));
  }
  const clean = (ref) => ref.replace(/[?#].*$/, '');
  return [
    ...relative.map((ref) => (ref.startsWith('/') ? path.posix.normalize(clean(ref).slice(1)) : path.posix.join(path.posix.dirname(file), clean(ref)))),
    ...fromRoot.map((ref) => path.posix.normalize(clean(ref))),
  ];
}

/**
 * Compare every reference under root with the real names. A name that matches
 * nothing in any case is left alone: some files are optional or downloaded.
 */
function checkNames(root) {
  const files = listFiles(root);
  // Folders count as names too: new URL('..', …) and the like point at them.
  const names = new Set(files.flatMap((f) => f.split('/').map((_, i, parts) => parts.slice(0, i + 1).join('/'))));
  const byLower = new Map([...names].map((n) => [n.toLowerCase(), n]));
  const wrong = [];
  let found = 0;
  for (const file of files.filter((f) => /\.(js|mjs|cjs|html|css)$/.test(f) || f === 'manifest.json')) {
    if (file.startsWith('vendor/') || file === SELF) continue;
    for (const ref of references(file, fs.readFileSync(path.join(root, file), 'utf8'))) {
      if (names.has(ref)) found++;
      else if (byLower.has(ref.toLowerCase())) wrong.push(`${file} names ${ref}, the file is ${byLower.get(ref.toLowerCase())}`);
    }
  }
  return { found, wrong };
}

test('every file the code names is spelled as on disk, capitals included', () => {
  const { found, wrong } = checkNames(ROOT);
  assert.deepEqual(wrong, []);
  // If the patterns above stop matching, the check would pass by finding nothing.
  assert.ok(found > 200, `only ${found} references found`);
});

test('a wrong capital is caught in each kind of reference', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'vdl-case-'));
  const write = (name, text) => {
    fs.mkdirSync(path.dirname(path.join(root, name)), { recursive: true });
    fs.writeFileSync(path.join(root, name), text);
  };
  try {
    for (const name of ['popup/view.js', 'popup/popup.css', 'icons/icon16.png', 'content/page.js']) write(name, '');
    write('background/main.js', [
      "import { a } from '../popup/View.js';",
      "import '../popup/view.js';",
      "const b = import('../Popup/view.js');",
      "const c = require('../content/Page.js');",
      "chrome.runtime.getURL('icons/Icon16.png?v=1');",
      "chrome.runtime.getURL('icons/not-there.png');",
    ].join('\n'));
    write('popup/popup.html', '<link href="Popup.css"><script src="view.js"></script><a href="https://x.test/View.js">');
    write('popup/theme.css', '@import "Popup.css"; b { background: url(../icons/ICON16.png) } i { background: url("data:x") }');
    write('manifest.json', JSON.stringify({ icons: { 16: 'icons/Icon16.png' }, content_scripts: [{ js: ['content/page.js'] }] }));
    const { found, wrong } = checkNames(root);
    assert.deepEqual(wrong.map((w) => w.split(', ')[0]).sort(), [
      'background/main.js names Popup/view.js',
      'background/main.js names content/Page.js',
      'background/main.js names icons/Icon16.png',
      'background/main.js names popup/View.js',
      'manifest.json names icons/Icon16.png',
      'popup/popup.html names popup/Popup.css',
      'popup/theme.css names icons/ICON16.png',
      'popup/theme.css names popup/Popup.css',
    ]);
    assert.equal(found, 3);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('git knows every file by the name it has on disk', (t) => {
  // Renaming popup.js to Popup.js on Windows changes the disk but not git, and
  // a Linux clone then gets the old name.
  const git = spawnSync('git', ['ls-files', '-z'], { cwd: ROOT, encoding: 'utf8' });
  if (git.status !== 0) return t.skip('not a git checkout');
  const onDisk = new Map(listFiles(ROOT).map((f) => [f.toLowerCase(), f]));
  const differ = git.stdout.split('\0').filter((f) => onDisk.has(f.toLowerCase()) && onDisk.get(f.toLowerCase()) !== f);
  assert.deepEqual(differ, []);
});
