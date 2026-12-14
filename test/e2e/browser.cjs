// Which browser binary the e2e run drives, from E2E_BROWSER:
//   (unset) or "chromium"  the newest Playwright Chromium build (the default)
//   "edge"                 Microsoft Edge, from its usual install folders
//   "opera"                Opera, then Opera GX, from their usual install folders
//   anything else          a path to a Chromium-based browser binary
// Branded Google Chrome 137 and later ignores --load-extension, so for Chrome
// pass the path to a Chrome for Testing build instead.

const fs = require('fs');
const os = require('os');

/** Usual install paths of each named browser, by platform. */
function installPaths(name, platform, env) {
  const local = env.LOCALAPPDATA || '';
  const pf = env.ProgramFiles || 'C:/Program Files';
  const pf86 = env['ProgramFiles(x86)'] || 'C:/Program Files (x86)';
  const table = {
    edge: {
      win32: [`${pf86}/Microsoft/Edge/Application/msedge.exe`, `${pf}/Microsoft/Edge/Application/msedge.exe`],
      linux: ['/opt/microsoft/msedge/msedge', '/usr/bin/microsoft-edge', '/usr/bin/microsoft-edge-stable'],
      darwin: ['/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge'],
    },
    opera: {
      win32: [`${local}/Programs/Opera/opera.exe`, `${local}/Programs/Opera GX/opera.exe`],
      linux: ['/usr/bin/opera', '/usr/lib/x86_64-linux-gnu/opera/opera', '/snap/bin/opera'],
      darwin: ['/Applications/Opera.app/Contents/MacOS/Opera', '/Applications/Opera GX.app/Contents/MacOS/Opera'],
    },
  };
  return (table[name] && table[name][platform]) || [];
}

/** Where Playwright keeps its browser builds on this platform. */
function playwrightRoot(platform, env, home) {
  if (env.PLAYWRIGHT_BROWSERS_PATH) return env.PLAYWRIGHT_BROWSERS_PATH;
  if (platform === 'win32') return `${env.LOCALAPPDATA || home + '/AppData/Local'}/ms-playwright`;
  if (platform === 'darwin') return `${home}/Library/Caches/ms-playwright`;
  return `${home}/.cache/ms-playwright`;
}

function findPlaywrightChromium(platform, env, home, exists, readdir) {
  const root = playwrightRoot(platform, env, home);
  if (!exists(root)) return null;
  const dirs = readdir(root).filter((d) => /^chromium-\d+$/.test(d))
    .sort((a, b) => parseInt(b.split('-')[1], 10) - parseInt(a.split('-')[1], 10));
  for (const d of dirs) {
    for (const rel of ['chrome-win64/chrome.exe', 'chrome-win/chrome.exe', 'chrome-linux/chrome', 'chrome-linux64/chrome',
      'chrome-mac/Chromium.app/Contents/MacOS/Chromium']) {
      const p = `${root}/${d}/${rel}`;
      if (exists(p)) return p;
    }
  }
  return null;
}

/**
 * The browser to drive: { exe, name } when found, else { exe: null, error }.
 * opts (for tests): platform, env, home, exists(path), readdir(path).
 */
function findBrowser(choice, opts = {}) {
  const platform = opts.platform || process.platform;
  const env = opts.env || process.env;
  const home = opts.home || os.homedir();
  const exists = opts.exists || fs.existsSync;
  const readdir = opts.readdir || fs.readdirSync;
  const want = (choice || '').trim();
  const key = want.toLowerCase();

  if (!want || key === 'chromium') {
    const exe = findPlaywrightChromium(platform, env, home, exists, readdir);
    return exe ? { exe, name: 'chromium' }
      : { exe: null, error: 'no Playwright Chromium found (npx playwright-core install chromium)' };
  }
  if (key === 'edge' || key === 'opera') {
    const exe = installPaths(key, platform, env).find((p) => exists(p));
    return exe ? { exe, name: key } : { exe: null, error: `${key} not found in its usual install folders; set E2E_BROWSER to its path` };
  }
  if (!exists(want)) return { exe: null, error: 'no browser at ' + want };
  return { exe: want, name: want.split(/[\\/]/).pop() };
}

module.exports = { findBrowser };
