# Backlog Small Fixes Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Stop YouTube ad/preview clips from showing as FILE cards, and list every quality of a stream whose page names its other qualities' playlists in its scripts.

**Architecture:** Page-scan captures of `googlevideo.com/videoplayback` are dropped at the service worker's intake, like network ones already are. A new classic content script finds `.m3u8` URLs in inline scripts; they arrive as `hint` captures, are probed like any stream, and in `buildSources` may only fold their qualities into an existing stream card of the same length — never form a card.

**Tech Stack:** Chromium MV3 extension, plain JS (ES modules in background/popup, classic scripts in content/), `node --test`, Playwright e2e (`npm run e2e`).

**Spec:** `docs/superpowers/specs/2026-12-13-backlog-small-fixes-design.md`

## Global Constraints

- Hints never create a card and never count toward "N hidden", even with reveal on.
- At most 20 hint URLs per page scan; only absolute `http(s)` URLs.
- Same-length rule for folding: ±1 s (`SAME_VIDEO_SECONDS`, unchanged).
- Extractor captures (`extractor: true`) are never dropped by the YouTube filter.
- No UI changes. No per-site reader.
- Tests: `npm test` all pass; `npm run e2e` all pass. Commits end with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`. Do not push.

## Review Focus

1. A URL first reported as a hint and later loaded by the page (or the reverse) must be a normal card — the real report wins. → Task 2 test.
2. A hint master whose variant the player itself loaded (a real media-playlist capture) must not swallow that real card. → Task 3 test.
3. A page with megabytes of inline JSON must not stall the scan. → Task 4 test (text cap).
4. Relative / protocol-relative `.m3u8` strings in scripts are ignored, not resolved. → Task 4 test.
5. With "N hidden" revealed, unmatched hints still show no card. → Task 3 test.

---

### Task 1: Ignore page-scan captures of YouTube player URLs

**Files:**
- Modify: `background/media-utils.js` (next to `isExtractorOwned`)
- Modify: `background/service_worker.js` (`addCapture` message handler, ~line 636)
- Test: `test/media-utils.test.js`

**Interfaces:**
- Produces: `export function ignoredCapture(entry: {url: string, extractor?: boolean}): boolean` — true when `!entry.extractor && isExtractorOwned(entry.url)`.

- [ ] **Step 1: Write the failing test**

```js
test('ignoredCapture: page-scan googlevideo clips are dropped, extractor ones kept', async () => {
  const { ignoredCapture } = await import('../background/media-utils.js');
  const clip = 'https://rr2---sn-aj5goc-5x.googlevideo.com/videoplayback?itag=18&dur=30.534&mime=video%2Fmp4';
  assert.equal(ignoredCapture({ url: clip, extractor: false }), true);
  assert.equal(ignoredCapture({ url: clip }), true);
  assert.equal(ignoredCapture({ url: clip, extractor: true }), false);
  assert.equal(ignoredCapture({ url: 'https://cdn.test/clip.mp4' }), false);
});
```

- [ ] **Step 2: Run** `node --test test/media-utils.test.js` — Expected: FAIL (`ignoredCapture` is not a function / not exported).
- [ ] **Step 3: Implement** `ignoredCapture` in `media-utils.js`; in the SW `addCapture` handler, after `captureFromMessage(partial)`, reply `{ ok: true, ignored: true }` and return without storing when `ignoredCapture(entry)`.
- [ ] **Step 4: Run** `npm test` — Expected: all pass.
- [ ] **Step 5: Commit** `fix: page-scan YouTube clips (ads, previews) no longer become FILE cards`

---

### Task 2: `hint` flag on captures

**Files:**
- Modify: `background/media-utils.js` (`mergeCapture`)
- Modify: `background/service_worker.js` (`CARD_FIELDS` gains `'hint'`)
- Test: `test/capture-merge.test.js`

**Interfaces:**
- Produces: capture field `hint: true` — present only while every report of that URL was a hint. `mergeCapture(existing, incoming)` sets `out.hint = true` only if both have `hint === true`; otherwise the key is absent.

- [ ] **Step 1: Write the failing test**

```js
test('mergeCapture: hint survives only while every report is a hint', async () => {
  const { mergeCapture } = await import('../background/media-utils.js');
  const u = 'https://cdn.test/720/master.m3u8';
  const hint = { url: u, kind: 'hls', source: 'script', hint: true };
  const real = { url: u, kind: 'hls', source: 'network' };
  assert.equal(mergeCapture(hint, { ...hint }).hint, true);
  assert.equal('hint' in mergeCapture(hint, real), false);
  assert.equal('hint' in mergeCapture(real, hint), false);
});
```

- [ ] **Step 2: Run** `node --test test/capture-merge.test.js` — Expected: FAIL (hint kept by first-non-null rule).
- [ ] **Step 3: Implement** the hint rule in `mergeCapture`; add `'hint'` to `CARD_FIELDS` so `captureFromMessage` keeps it.
- [ ] **Step 4: Run** `npm test` — Expected: all pass.
- [ ] **Step 5: Commit** `feat(capture): hint flag that a real report clears`

---

### Task 3: Hints fold qualities into existing stream cards only

**Files:**
- Modify: `background/sources.js` (`buildSources` HLS branch, variant-URL folding, `mergeSameVideoHls`)
- Test: `test/sources.test.js`

**Interfaces:**
- Consumes: capture `hint` (Task 2); existing `hlsInfo` shapes.
- Produces: no new exports. Behaviour: an HLS group is a hint group when all its captures are hints. Hint groups never become merge targets; a probed, usable hint group whose duration is within `SAME_VIDEO_SECONDS` of a non-hint card adds its options (deduped by id) and URLs to it. All hint groups are then deleted before cards are finished — merged or not — so they are never shown or counted as hidden. Variant URLs of **hint** masters do not go into `variantUrls` (only non-hint masters fold away media playlists).

Test helpers: reuse `qMaster(q, h, bw, dur)` and `cap`, `ctx` from the file.

- [ ] **Step 1: Write the failing tests**

```js
const hintCap = (url) => cap({ url, kind: 'hls', source: 'script', hint: true });

test('a hint of the same length adds its quality to the stream card', () => {
  const real = 'https://cdn.test/720/master.m3u8', hint = 'https://cdn.test/360/master.m3u8';
  const { sources, hiddenCount } = buildSources([cap({ url: real, kind: 'hls' }), hintCap(hint)],
    ctx({ hls: { [real]: qMaster('720', 720, 2_500_000), [hint]: qMaster('360', 360, 900_000) } }));
  assert.equal(sources.length, 1);
  assert.deepEqual(sources[0].options.filter(notMp3).map((o) => o.height).sort((a, b) => a - b), [360, 720]);
  assert.equal(hiddenCount, 0);
});

test('a hint that matches no card, or is unprobed, makes no card — even revealed', () => {
  const real = 'https://cdn.test/720/master.m3u8';
  const other = 'https://cdn.test/ad/master.m3u8', pending = 'https://cdn.test/p/master.m3u8';
  for (const reveal of [false, true]) {
    const { sources, hiddenCount } = buildSources([cap({ url: real, kind: 'hls' }), hintCap(other), hintCap(pending)],
      ctx({ reveal, hls: { [real]: qMaster('720', 720, 2_500_000, 840), [other]: qMaster('ad', 360, 900_000, 30) } }));
    assert.equal(sources.length, 1);
    assert.equal(hiddenCount, 0);
  }
});

test('a hint is never the card others fold into', () => {
  const hint = 'https://cdn.test/1080/master.m3u8', real = 'https://cdn.test/720/master.m3u8';
  const { sources } = buildSources([hintCap(hint), cap({ url: real, kind: 'hls' })],
    ctx({ hls: { [hint]: qMaster('1080', 1080, 5_000_000), [real]: qMaster('720', 720, 2_500_000) } }));
  assert.equal(sources.length, 1);
  assert.ok(sources[0].urls.includes(real));
  assert.deepEqual(sources[0].options.filter(notMp3).map((o) => o.height).sort((a, b) => a - b), [720, 1080]);
});

test('a real media playlist is not folded away into a hint master', () => {
  const hint = 'https://cdn.test/720/master.m3u8';
  const media = 'https://cdn.test/720/index.m3u8'; // the hint master's variant, loaded by the player
  const { sources } = buildSources([hintCap(hint), cap({ url: media, kind: 'hls' })],
    ctx({ hls: { [hint]: qMaster('720', 720, 2_500_000), [media]: { ok: true, kind: 'media', duration: 840, encrypted: false, live: false, segments: 84 } } }));
  assert.equal(sources.length, 1);
  assert.ok(sources[0].urls.includes(media));
});
```

Note: `qMaster(q, …)` builds variant URL `https://cdn.test/${q}/index.m3u8`, so the last test's `media` is that hint master's variant.

- [ ] **Step 2: Run** `node --test test/sources.test.js` — Expected: the 4 new tests FAIL.
- [ ] **Step 3: Implement** in `sources.js`: mark hint groups (`base()` records `_hint` = all captures hint); skip hint masters when filling `variantUrls`; in `mergeSameVideoHls`, pick primaries from non-hint groups first, then fold matching hint groups into them, then delete every hint group; strip `_hint` with the other temp fields.
- [ ] **Step 4: Run** `npm test` — Expected: all pass (existing merge tests unchanged).
- [ ] **Step 5: Commit** `feat(sources): stream hints fold extra qualities into an existing card`

---

### Task 4: Find `.m3u8` URLs in page scripts

**Files:**
- Create: `content/hls-hints.js` (classic script)
- Modify: `content/content.js` (send hints), `manifest.json` (load `content/hls-hints.js` before `content/content.js` in the same isolated-world entry)
- Test: `test/hls-hints.test.js`

**Interfaces:**
- Produces: classic script defining `globalThis.vdlFindM3u8Urls(text: string, max = 20): string[]` — distinct absolute `http(s)` URLs whose path ends in `.m3u8`, optional query kept, in first-seen order, after unescaping `\/` → `/`, `&` → `&`, `&amp;` → `&`. Only the first `MAX_SCAN_CHARS = 2_000_000` characters of `text` are scanned.
- `content.js`: `scanScripts()` joins the text of `script:not([src])` elements, calls `vdlFindM3u8Urls`, and sends each new URL as `addCapture` `{ url, kind: 'hls', source: 'script', hint: true, pageUrl, pageTitle, extractor: false }`. Runs on DOMContentLoaded (or at once if already parsed) and on `vdl.rescan`; its own seen-set is cleared on rescan. Skips silently if `vdlFindM3u8Urls` is missing.

Test loads the classic script into a sandbox:

```js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

const box = {};
box.globalThis = box;
vm.runInNewContext(fs.readFileSync(new URL('../content/hls-hints.js', import.meta.url), 'utf8'), box);
const find = box.vdlFindM3u8Urls;
```

- [ ] **Step 1: Write the failing tests**

```js
test('finds escaped JSON and plain playlist URLs, query kept, deduped', () => {
  const text = 'var fv = {"mediaDefinitions":[{"videoUrl":"https:\\/\\/cdn.test\\/1080P\\/master.m3u8?ttl=1\\u0026hash=a"},' +
    '{"videoUrl":"https:\\/\\/cdn.test\\/720P\\/master.m3u8?ttl=1\\u0026hash=b"}]};' +
    ' setHLS("https://cdn.test/720P/master.m3u8?ttl=1&amp;hash=b"); x = "https://cdn.test/a.mp4";';
  assert.deepEqual([...find(text)], [
    'https://cdn.test/1080P/master.m3u8?ttl=1&hash=a',
    'https://cdn.test/720P/master.m3u8?ttl=1&hash=b',
  ]);
});

test('relative and protocol-relative playlists are ignored', () => {
  assert.deepEqual([...find('a="/hls/master.m3u8"; b="//cdn.test/x.m3u8"; c="master.m3u8"')], []);
});

test('at most 20 URLs; text past the scan cap is not read', () => {
  const many = Array.from({ length: 30 }, (_, i) => `"https://cdn.test/${i}.m3u8"`).join(',');
  assert.equal(find(many).length, 20);
  assert.equal(find(many, 5).length, 5);
  const late = 'x'.repeat(2_000_001) + '"https://cdn.test/late.m3u8"';
  assert.deepEqual([...find(late)], []);
});
```

- [ ] **Step 2: Run** `node --test test/hls-hints.test.js` — Expected: FAIL (file missing).
- [ ] **Step 3: Implement** `content/hls-hints.js`; wire `scanScripts()` into `content.js`; add the file to `manifest.json`.
- [ ] **Step 4: Run** `npm test` — Expected: all pass.
- [ ] **Step 5: Commit** `feat(content): find stream playlists named in page scripts`

---

### Task 5: End-to-end check, docs

**Files:**
- Modify: `test/e2e/fixture.cjs` (bump `DIR` to `vdl-e2e-fixture-v4`; new page; header comment)
- Modify: `test/e2e/run.cjs` (case 11)
- Modify: `README.md` (usage: extra qualities from page scripts; Privacy: playlists named in the page are fetched to list qualities), `docs/BACKLOG.md` (remove the two fixed issues)

**Interfaces:**
- Consumes: Tasks 1–4.
- Fixture page `/multiq.html`: fetches only `m720.m3u8` (the existing one-quality 720p master, 30 s); its inline script names, JSON-escaped, `http:\/\/127.0.0.1:8765\/m360.m3u8`, `…\/m720.m3u8` and `…\/short.m3u8` (5 s). Check the existing serve paths for these files before writing it.

- [ ] **Step 1: Write case 11** in `run.cjs`: open `multiq.html`, open the popup, wait for one `.card:has(.badge.hls)`; open its `.select` listbox and expect rows containing `360` and `720`; expect exactly one card in total and `#hidden-link` hidden.
- [ ] **Step 2: Run** `npm run e2e` — Expected: case 11 FAILS if Task 4's wiring is stashed (only 720 listed); passes with it. Record both results.
- [ ] **Step 3: Update** README and BACKLOG as listed.
- [ ] **Step 4: Run** `npm test` and `npm run e2e` — Expected: all unit tests pass; e2e 12/12.
- [ ] **Step 5: Commit** `test(e2e): stream qualities named in page scripts; docs`
