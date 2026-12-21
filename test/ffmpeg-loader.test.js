import { test } from 'node:test';
import assert from 'node:assert/strict';
import { removeFiles } from '../offscreen/ffmpeg-loader.js';

test('removeFiles deletes every name and carries on past one that is missing', async () => {
  const deleted = [];
  const ffmpeg = {
    async deleteFile(name) {
      if (name === 'gone') throw new Error('no such file');
      deleted.push(name);
    },
  };
  await removeFiles(ffmpeg, new Set(['a', 'gone', 'b']));
  assert.deepEqual(deleted, ['a', 'b']);
});
