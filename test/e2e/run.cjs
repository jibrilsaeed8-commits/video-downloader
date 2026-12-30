// End-to-end tests: load the unpacked extension in a Chromium-based browser
// (Playwright's Chromium by default), drive the real popup against the local
// HLS fixture. Dev-only.
//
//   npm run e2e
//
//   E2E_ONLY=25 npm run e2e        (only case 25; "25,7" for several)
//   E2E_BROWSER=edge npm run e2e   (Edge; also "opera" or a browser path: see browser.cjs)
//   E2E_EXT=dist/edge npm run e2e  (load a built folder instead of the source)
//
// Needs: `npm i` (playwright-core), a Playwright Chromium build
// (npx playwright-core install chromium) or the browser named, and ffmpeg +
// ffprobe on PATH.
// Skips (exit 0) with a message when any of those is missing; with
// E2E_REQUIRED=1 that is a failure (exit 1).
//
// The launch and helpers live in harness.cjs; the cases live in cases/, one
// file per area. Each case file exports (env) => ({ '<number>': () => check(...) }).

const harness = require('./harness.cjs');

const caseFiles = ['download', 'detection', 'media', 'hiding', 'dash', 'live', 'names', 'subtitles'];
// The order the cases run in. Cases share the master tab and the recording
// state, so it matters; E2E_ONLY filters on these numbers.
const ORDER = [
  '1', '2', '3', '3b', '4', '5', '6', '7', '8', '9', '10', '25', '26', '11', '12', '14', '16', '17', '18', '13',
  '19', '20', '21', '23', '24', '22', '27', '28', '29',
];

(async () => {
  const env = await harness.start();
  try {
    const cases = {};
    for (const name of caseFiles) Object.assign(cases, require('./cases/' + name + '.cjs')(env));
    for (const n of ORDER) await cases[n]();
  } finally {
    await env.close();
  }

  const { results } = harness;
  const failed = results.filter(([, ok]) => !ok).length;
  console.log(`\n${results.length - failed}/${results.length} passed`);
  process.exit(failed ? 1 : 0);
})().catch((err) => { console.error(err); process.exit(1); });
