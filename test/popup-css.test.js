import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

// Regression: panels/boxes toggled with the `hidden` attribute have class
// rules that set `display: flex`, which beats the browser's own
// `[hidden] { display: none }`. Without an explicit author rule, hidden
// panels render anyway: the settings panel and HLS confirm box stacked up and
// pushed the HLS controls out of the popup, so Start looked dead.
test('popup.css forces [hidden] elements to display:none', () => {
  const css = readFileSync(new URL('../popup/popup.css', import.meta.url), 'utf8')
    .replace(/\/\*[\s\S]*?\*\//g, '');
  assert.match(css, /\[hidden\]\s*\{\s*display\s*:\s*none\s*!important\s*;?\s*\}/);
});

// Without this the browser draws scrollbars, unticked boxes and the selects'
// lists light, beside the popup's fixed dark colours.
test('popup.css tells the browser that the popup is dark', () => {
  const css = readFileSync(new URL('../popup/popup.css', import.meta.url), 'utf8');
  assert.match(css, /:root\s*\{[^}]*color-scheme:\s*dark;/);
});
