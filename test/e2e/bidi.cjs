// Drives Firefox for the e2e run over WebDriver BiDi (Playwright can't load
// Firefox add-ons). It offers the small part of Playwright's API that run.cjs
// uses: a context with newPage(), pages with goto/evaluate/$/$$/$eval/$$eval/
// waitForSelector/click/…, element handles, and `background.evaluate` in place
// of the Chromium service worker. Dev-only; needs Firefox 138+ (webExtension.install).
//
// How it gets around Firefox's limits:
// - The add-on is installed as a temporary add-on, with its internal UUID fixed
//   by a pref, so its pages are at a known moz-extension:// address.
// - BiDi may not navigate a tab to a moz-extension:// page, so those tabs are
//   opened from the browser window's own script (MOZ_REMOTE_ALLOW_SYSTEM_ACCESS).
// - There is no handle on the event page, so `background.evaluate` runs in a
//   blank extension page (e2e-helper.html, added to a temporary copy of the
//   add-on), which has the same chrome.* APIs.

const fs = require('fs');
const net = require('net');
const path = require('path');
const { spawn } = require('child_process');
const { pathToFileURL } = require('url');
const { parseSelector, QUERY_SOURCE } = require('./selector.cjs');

const UUID = '6f1c2a3b-4d5e-4f60-8a71-92b3c4d5e6f7';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function freePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => { const { port } = srv.address(); srv.close(() => resolve(port)); });
  });
}

class Bidi {
  constructor(ws) {
    this.ws = ws;
    this.n = 0;
    this.pending = new Map();
    this.listeners = [];
    ws.onmessage = (e) => {
      const msg = JSON.parse(e.data);
      if (msg.id && this.pending.has(msg.id)) {
        const { resolve, reject, method } = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        if (msg.type === 'error') reject(new Error(method + ': ' + msg.error + ': ' + msg.message));
        else resolve(msg.result);
      } else if (msg.type === 'event') {
        for (const fn of this.listeners) fn(msg.method, msg.params);
      }
    };
    ws.onclose = () => {
      for (const { reject, method } of this.pending.values()) reject(new Error(method + ': connection closed'));
      this.pending.clear();
    };
  }

  send(method, params = {}) {
    return new Promise((resolve, reject) => {
      const id = ++this.n;
      this.pending.set(id, { resolve, reject, method });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }

  static async connect(port, timeoutMs) {
    const t0 = Date.now();
    for (;;) {
      try {
        const ws = await new Promise((resolve, reject) => {
          const w = new WebSocket(`ws://127.0.0.1:${port}/session`);
          w.onopen = () => resolve(w);
          w.onerror = () => reject(new Error('no connection'));
        });
        return new Bidi(ws);
      } catch {
        if (Date.now() - t0 > timeoutMs) throw new Error('Firefox did not open WebDriver BiDi on port ' + port);
        await sleep(250);
      }
    }
  }
}

/** A page function's source, called with JSON in and JSON out (undefined kept). */
const UNDEF = '__e2e_undefined__';
const toArg = (v) => ({ type: 'string', value: v === undefined ? UNDEF : JSON.stringify(v) });
const fromJson = (r) => (r.type === 'string' && r.value !== UNDEF ? JSON.parse(r.value) : undefined);
const PARSE = `(s) => s === ${JSON.stringify(UNDEF)} ? undefined : JSON.parse(s)`;
const OUT = `(v) => v === undefined ? ${JSON.stringify(UNDEF)} : JSON.stringify(v)`;

class ElementHandle {
  constructor(page, sharedId) { this.page = page; this.sharedId = sharedId; }

  evaluate(fn, arg) {
    return this.page._json(`async function (el, a) { return (${OUT})(await (${fn})(el, (${PARSE})(a))); }`,
      [{ sharedId: this.sharedId }, toArg(arg)]);
  }

  innerText() { return this.evaluate((el) => el.innerText); }

  async $(selector) {
    const r = await this.page._call(`function (el, steps) { return (${QUERY_SOURCE})(el, JSON.parse(steps))[0] || null; }`,
      [{ sharedId: this.sharedId }, { type: 'string', value: JSON.stringify(parseSelector(selector)) }]);
    return r.type === 'node' ? new ElementHandle(this.page, r.sharedId) : null;
  }

  async click() {
    await this.evaluate((el) => el.scrollIntoView({ block: 'center', inline: 'center' }));
    await this.page.ctx.bidi.send('input.performActions', {
      context: this.page.id,
      actions: [{
        type: 'pointer', id: 'mouse', parameters: { pointerType: 'mouse' },
        actions: [
          { type: 'pointerMove', x: 0, y: 0, origin: { type: 'element', element: { sharedId: this.sharedId } } },
          { type: 'pointerDown', button: 0 },
          { type: 'pointerUp', button: 0 },
        ],
      }],
    });
  }
}

const VISIBLE = `(el) => { const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0 && getComputedStyle(el).visibility !== 'hidden'; }`;

/** WebDriver key values for the named keys the cases press. */
const KEYS = { Escape: '\uE00C', Enter: '\uE007', Tab: '\uE004', ArrowDown: '\uE015', ArrowUp: '\uE013' };

class Page {
  constructor(ctx, id) {
    this.ctx = ctx;
    this.id = id;
    this.errorHandlers = [];
    this.keyboard = {
      press: async (key) => {
        const value = KEYS[key] || key;
        await ctx.bidi.send('input.performActions', {
          context: this.id,
          actions: [{ type: 'key', id: 'keyboard', actions: [{ type: 'keyDown', value }, { type: 'keyUp', value }] }],
        });
      },
    };
  }

  async _call(functionDeclaration, args) {
    const r = await this.ctx.bidi.send('script.callFunction', {
      functionDeclaration, arguments: args, target: { context: this.id }, awaitPromise: true,
      resultOwnership: 'none', serializationOptions: { maxDomDepth: 0, maxObjectDepth: 1 },
    });
    if (r.type === 'exception') throw new Error(r.exceptionDetails.text);
    return r.result;
  }

  async _json(decl, args) { return fromJson(await this._call(decl, args)); }

  async goto(url) {
    if (url.startsWith('moz-extension:')) return this._openExtensionPage(url);
    await this.ctx.bidi.send('browsingContext.navigate', { context: this.id, url, wait: 'complete' });
  }

  /** BiDi may not navigate to moz-extension:// pages: open a new tab from the browser window instead. */
  async _openExtensionPage(url) {
    const { bidi } = this.ctx;
    const before = new Set((await bidi.send('browsingContext.getTree', {})).contexts.map((c) => c.context));
    const win = (await bidi.send('browsingContext.getTree', { 'moz:scope': 'chrome' })).contexts[0].context;
    const r = await bidi.send('script.evaluate', {
      expression: `gBrowser.selectedTab = gBrowser.addTab(${JSON.stringify(url)}, `
        + '{ triggeringPrincipal: Services.scriptSecurityManager.getSystemPrincipal() }); 0',
      target: { context: win }, awaitPromise: false,
    });
    if (r.type === 'exception') throw new Error('opening ' + url + ': ' + r.exceptionDetails.text);
    let id = null;
    for (let i = 0; i < 100 && !id; i++) {
      const found = (await bidi.send('browsingContext.getTree', {})).contexts.find((c) => !before.has(c.context));
      if (found) id = found.context; else await sleep(100);
    }
    if (!id) throw new Error('no tab opened for ' + url);
    const old = this.id;
    this.id = id;
    this.ctx.pages.set(id, this);
    this.ctx.pages.delete(old);
    await bidi.send('browsingContext.close', { context: old }).catch(() => {});
    await this.waitForFunction(() => document.readyState === 'complete', undefined, { timeout: 15000 });
  }

  evaluate(fn, arg) {
    return this._json(`async function (a) { return (${OUT})(await (${fn})((${PARSE})(a))); }`, [toArg(arg)]);
  }

  async waitForFunction(fn, arg, { timeout = 30000 } = {}) {
    const t0 = Date.now();
    for (;;) {
      const v = await this.evaluate(fn, arg).catch(() => undefined);
      if (v) return v;
      if (Date.now() - t0 > timeout) throw new Error('waitForFunction timed out: ' + String(fn).slice(0, 80));
      await sleep(100);
    }
  }

  async $(selector) {
    const r = await this._call(`function (steps) { return (${QUERY_SOURCE})(document, JSON.parse(steps))[0] || null; }`,
      [{ type: 'string', value: JSON.stringify(parseSelector(selector)) }]);
    return r.type === 'node' ? new ElementHandle(this, r.sharedId) : null;
  }

  async $$(selector) {
    const r = await this._call(`function (steps) { return (${QUERY_SOURCE})(document, JSON.parse(steps)); }`,
      [{ type: 'string', value: JSON.stringify(parseSelector(selector)) }]);
    return (r.value || []).filter((n) => n.type === 'node').map((n) => new ElementHandle(this, n.sharedId));
  }

  $eval(selector, fn, arg) {
    return this._json(`async function (steps, sel, a) {
      const el = (${QUERY_SOURCE})(document, JSON.parse(steps))[0];
      if (!el) throw new Error('$eval: no element for ' + sel);
      return (${OUT})(await (${fn})(el, (${PARSE})(a)));
    }`, [{ type: 'string', value: JSON.stringify(parseSelector(selector)) }, { type: 'string', value: selector }, toArg(arg)]);
  }

  $$eval(selector, fn, arg) {
    return this._json(`async function (steps, a) {
      return (${OUT})(await (${fn})((${QUERY_SOURCE})(document, JSON.parse(steps)), (${PARSE})(a)));
    }`, [{ type: 'string', value: JSON.stringify(parseSelector(selector)) }, toArg(arg)]);
  }

  /** Waits for the first element matching selector to be visible; returns its handle. */
  async waitForSelector(selector, { timeout = 30000 } = {}) {
    const steps = { type: 'string', value: JSON.stringify(parseSelector(selector)) };
    const t0 = Date.now();
    for (;;) {
      const r = await this._call(`function (steps) {
        const el = (${QUERY_SOURCE})(document, JSON.parse(steps))[0];
        return el && (${VISIBLE})(el) ? el : null;
      }`, [steps]).catch(() => ({ type: 'null' }));
      if (r.type === 'node') return new ElementHandle(this, r.sharedId);
      if (Date.now() - t0 > timeout) throw new Error(`waitForSelector: "${selector}" not visible after ${timeout} ms`);
      await sleep(100);
    }
  }

  /**
   * The popup may redraw a card between finding its button and pressing it. The
   * move then fails, before the button goes down, so looking again (as
   * Playwright does) can't click twice.
   */
  async click(selector, { timeout = 30000 } = {}) {
    const end = Date.now() + timeout;
    for (;;) {
      const el = await this.waitForSelector(selector, { timeout: Math.max(1, end - Date.now()) });
      try {
        return await el.click();
      } catch (err) {
        if (Date.now() >= end || !/move target out of bounds|no such node|stale element/.test(err.message)) throw err;
      }
    }
  }

  waitForTimeout(ms) { return sleep(ms); }

  async reload() { await this.ctx.bidi.send('browsingContext.reload', { context: this.id, wait: 'complete' }); }

  async setViewportSize({ width, height }) {
    await this.ctx.bidi.send('browsingContext.setViewport', { context: this.id, viewport: { width, height } });
  }

  on(event, fn) { if (event === 'pageerror') this.errorHandlers.push(fn); }

  async close() {
    this.ctx.pages.delete(this.id);
    await this.ctx.bidi.send('browsingContext.close', { context: this.id }).catch(() => {});
  }
}

class Context {
  constructor(bidi, proc) {
    this.bidi = bidi;
    this.proc = proc;
    this.pages = new Map();
    this.extensionBase = `moz-extension://${UUID}/`;
    bidi.listeners.push((method, params) => {
      if (method !== 'log.entryAdded' || params.type !== 'javascript' || params.level !== 'error') return;
      const page = params.source && this.pages.get(params.source.context);
      if (page) for (const fn of page.errorHandlers) fn({ message: params.text });
    });
  }

  async newPage() {
    const { context } = await this.bidi.send('browsingContext.create', { type: 'tab' });
    const page = new Page(this, context);
    this.pages.set(context, page);
    return page;
  }

  async close() {
    await this.bidi.send('browser.close').catch(() => {});
    await new Promise((resolve) => {
      if (this.proc.exitCode !== null) return resolve();
      const t = setTimeout(() => { try { this.proc.kill(); } catch { /* gone */ } resolve(); }, 5000);
      this.proc.once('exit', () => { clearTimeout(t); resolve(); });
    });
  }
}

/**
 * Starts Firefox headless with a fresh profile and the add-on installed.
 * @param {{ exe: string, ext: string, root: string, tmp: string, downloadsPath: string, idleTimeoutMs?: number }} o
 *        ext: the add-on folder (the source or a built dist/firefox); root: the
 *        repository (for scripts/build.mjs); tmp: a scratch folder of this run.
 */
async function launchFirefox({ exe, ext, root, tmp, downloadsPath, idleTimeoutMs }) {
  const { manifestFor, shipFiles, GECKO_ID } = await import(pathToFileURL(path.join(root, 'scripts', 'build.mjs')).href);

  // A temporary copy of the add-on, with the Firefox manifest and the helper page.
  const copy = path.join(tmp, 'firefox-addon');
  for (const f of shipFiles(ext)) {
    fs.mkdirSync(path.dirname(path.join(copy, f)), { recursive: true });
    fs.copyFileSync(path.join(ext, f), path.join(copy, f));
  }
  const manifest = JSON.parse(fs.readFileSync(path.join(copy, 'manifest.json'), 'utf8'));
  const ffManifest = manifest.background && manifest.background.service_worker ? manifestFor(manifest, 'firefox') : manifest;
  fs.writeFileSync(path.join(copy, 'manifest.json'), JSON.stringify(ffManifest, null, 2));
  fs.writeFileSync(path.join(copy, 'e2e-helper.html'), '<!doctype html><meta charset="utf-8"><title>e2e helper</title>\n');
  const geckoId = ffManifest.browser_specific_settings.gecko.id || GECKO_ID;

  const profile = path.join(tmp, 'firefox-profile');
  fs.mkdirSync(profile, { recursive: true });
  const prefs = {
    'extensions.webextensions.uuids': JSON.stringify({ [geckoId]: UUID }),
    'browser.download.dir': downloadsPath,
    'browser.download.folderList': 2,
    'browser.download.useDownloadDir': true,
    'browser.download.always_ask_before_handling_new_types': false,
    'browser.download.alwaysOpenPanel': false,
    'browser.download.start_downloads_in_tmp_dir': false,
    'browser.shell.checkDefaultBrowser': false,
    'browser.aboutwelcome.enabled': false,
    'datareporting.policy.dataSubmissionEnabled': false,
    // Tabs the run is not looking at keep playing and keep their timers.
    'media.autoplay.default': 0,
    'media.autoplay.blocking_policy': 0,
    'media.block-autoplay-until-in-foreground': false,
    'media.suspend-bkgnd-video.enabled': false,
    'dom.min_background_timeout_value': 4,
    'dom.timeout.enable_budget_timer_throttling': false,
  };
  if (idleTimeoutMs) prefs['extensions.background.idle.timeout'] = idleTimeoutMs;
  fs.writeFileSync(path.join(profile, 'user.js'),
    Object.entries(prefs).map(([k, v]) => `user_pref(${JSON.stringify(k)}, ${JSON.stringify(v)});`).join('\n') + '\n');

  const port = await freePort();
  const proc = spawn(exe, ['-headless', '-no-remote', '-profile', profile, '--remote-debugging-port', String(port)], {
    stdio: 'ignore', env: { ...process.env, MOZ_REMOTE_ALLOW_SYSTEM_ACCESS: '1' },
  });
  let bidi;
  try {
    bidi = await Bidi.connect(port, 30000);
    await bidi.send('session.new', { capabilities: {} });
    await bidi.send('session.subscribe', { events: ['log.entryAdded'] });
    await bidi.send('webExtension.install', { extensionData: { type: 'path', path: copy } });
  } catch (err) {
    try { proc.kill(); } catch { /* gone */ }
    throw err;
  }
  const ctx = new Context(bidi, proc);
  const helper = await ctx.newPage();
  await helper.goto(ctx.extensionBase + 'e2e-helper.html');
  await helper.waitForFunction(async () => {
    try {
      const bg = await chrome.runtime.getBackgroundPage();
      return !!bg && bg.document.readyState === 'complete';
    } catch {
      return false;
    }
  }, undefined, { timeout: 20000 });
  ctx.background = { evaluate: (fn, arg) => helper.evaluate(fn, arg) };
  ctx.userAgent = await helper.evaluate(() => navigator.userAgent);
  return ctx;
}

module.exports = { launchFirefox };
