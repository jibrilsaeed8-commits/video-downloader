// Tests for background/queue-save.js: saving a finished blob, and the one retry under a plain name.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createSaves } from '../background/queue-save.js';

function setup({ refuse = 0, failSave = false } = {}) {
  const asked = [];
  const deps = {
    downloads: {
      async download({ filename }) {
        asked.push(filename);
        if (asked.length <= refuse) throw new Error('Invalid filename');
        return asked.length;
      },
    },
  };
  const saves = createSaves({ deps, save: async (job) => { if (failSave && job.downloadId) throw new Error('storage is full'); } });
  return { asked, saves, job: { filename: 'Clips/Title.mp4', blobUrl: 'blob:1', downloadId: null } };
}

test('a refused name is replaced by a plain one, once', async () => {
  const { asked, saves, job } = setup({ refuse: 1 });
  await saves.startSave(job, job, false);
  assert.deepEqual(asked, ['Clips/Title.mp4', 'download.mp4']);
  assert.equal(job.downloadId, 2);
});

test('a refused plain name is an error, not a third try', async () => {
  const { asked, saves, job } = setup({ refuse: 2 });
  await assert.rejects(saves.startSave(job, job, false), /Invalid filename/);
  assert.equal(asked.length, 2);
});

test('when only storing the job fails, the file is not downloaded a second time', async () => {
  const { asked, saves, job } = setup({ failSave: true });
  await assert.rejects(saves.startSave(job, job, false), /storage is full/);
  assert.deepEqual(asked, ['Clips/Title.mp4']);
  assert.equal(job.downloadId, 1, 'the running download is still known');
});
