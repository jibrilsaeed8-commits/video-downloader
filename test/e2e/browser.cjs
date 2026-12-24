// Which browser binary the e2e run drives, from E2E_BROWSER:
//   (unset) or "chromium"  the newest Playwright Chromium build (the default);
//                          on Linux also the one setup-ubuntu.sh installs
//   "edge"                 Microsoft Edge, from its usual install folders
//   "opera"                Opera, then Opera GX, from their usual install folders
//   "firefox"              Firefox, from its usual install folders (driven over
//                          WebDriver BiDi by bidi.cjs, not by Playwright)
//   anything else          a path to a browser binary (Firefox when its name
//                          says so, else Chromium-based)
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
    firefox: {
      win32: [`${pf}/Mozilla Firefox/firefox.exe`, `${pf86}/Mozilla Firefox/firefox.exe`],
      linux: ['/usr/bin/firefox', '/usr/lib/firefox/firefox', '/snap/bin/firefox'],
      darwin: ['/Applications/Firefox.app/Contents/MacOS/firefox'],
    },
    opera: {
      win32: [`${local}/Programs/Opera/opera.exe`, `${local}/Programs/Opera GX/opera.exe`],
      linux: ['/usr/bin/opera', '/usr/lib/x86_64-linux-gnu/opera/opera', '/snap/bin/opera'],
      darwin: ['/Applications/Opera.app/Contents/MacOS/Opera', '/Applications/Opera GX.app/Contents/MacOS/Opera'],
    },
  };
  return (table[name] && table[name][platform]) || [];
}

/**
 * Where Playwright's browser builds can be on this platform, best first. The
 * second Linux folder is where test/linux/setup-ubuntu.sh puts them, for every
 * user of the machine.
 */
function playwrightRoots(platform, env, home) {
  if (env.PLAYWRIGHT_BROWSERS_PATH) return [env.PLAYWRIGHT_BROWSERS_PATH];
  if (platform === 'win32') return [`${env.LOCALAPPDATA || home + '/AppData/Local'}/ms-playwright`];
  if (platform === 'darwin') return [`${home}/Library/Caches/ms-playwright`];
  return [`${home}/.cache/ms-playwright`, '/ms-playwright'];
}

function findPlaywrightChromium(root, exists, readdir) {
  if (!exists(root)) return null;
  const dirs = readdir(root).filter((d) => /^chromium-\d+$/.test(d))
    .sort((a, b) => parseInt(b.split('-')[1], 10) - parseInt(a.split('-')[1], 10));
  for (const d of dirs) {
    for (const rel of ['chrome-win64/chrome.exe', 'chrome-win/chrome.exe', 'chrome-linux/chrome', 'chrome-linux64/chrome',
      'chrome-linux-arm64/chrome', 'chrome-mac/Chromium.app/Contents/MacOS/Chromium']) {
      const p = `${root}/${d}/${rel}`;
      if (exists(p)) return p;
    }
  }
  return null;
}

/**
 * The browser to drive: { exe, name, engine } when found ("chromium" or
 * "gecko"), else { exe: null, error }.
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
    let exe = null;
    for (const root of playwrightRoots(platform, env, home)) exe = exe || findPlaywrightChromium(root, exists, readdir);
    return exe ? { exe, name: 'chromium', engine: 'chromium' }
      : { exe: null, error: 'no Playwright Chromium found (npx playwright-core install chromium)' };
  }
  if (key === 'edge' || key === 'opera' || key === 'firefox') {
    const exe = installPaths(key, platform, env).find((p) => exists(p));
    return exe ? { exe, name: key, engine: key === 'firefox' ? 'gecko' : 'chromium' } : { exe: null, error: `${key} not found in its usual install folders; set E2E_BROWSER to its path` };
  }
  if (!exists(want)) return { exe: null, error: 'no browser at ' + want };
  const name = want.split(/[\\/]/).pop();
  return { exe: want, name, engine: /firefox/i.test(name) ? 'gecko' : 'chromium' };
}

/**
 * Whether this browser is a Snap, which has a private /tmp. Ubuntu's own
 * /usr/bin/firefox and /usr/bin/chromium-browser are scripts that start one.
 */
function isSnap(exe, readFile = fs.readFileSync) {
  if (exe.startsWith('/snap/')) return true;
  if (!exe.startsWith('/usr/bin/')) return false;
  try { return readFile(exe).subarray(0, 4096).includes('/snap/bin/'); } catch { return false; }
}

module.exports = { findBrowser, isSnap };
