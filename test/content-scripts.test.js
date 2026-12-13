import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const manifest = JSON.parse(fs.readFileSync(new URL('../manifest.json', import.meta.url), 'utf8'));

test('Force detection injects the same isolated-world scripts the manifest loads', async () => {
  const { contentScriptFiles } = await import('../background/content-scripts.js');
  assert.deepEqual(contentScriptFiles(manifest), ['content/hls-hints.js', 'content/content.js']);
  assert.deepEqual(contentScriptFiles({}), ['content/content.js']);
});
