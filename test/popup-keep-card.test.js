// Tests for popup/keep-card.js: when the popup may keep a card's DOM node
// instead of swapping in a fresh one.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { keepCard } from '../popup/keep-card.js';

const CARD = '<div class="card"><div class="state-line"><button class="btn">Cancel</button></div></div>';
const OTHER = '<div class="card"><div class="state-line"><span>✓ Downloaded</span></div></div>';

test('a card with a running job that would look the same is kept', () => {
  for (const state of ['queued', 'running', 'muxing', 'saving', 'recording']) {
    assert.equal(keepCard({ state }, CARD, CARD), true, state);
  }
});

test('a card with a running job that would look different is rebuilt', () => {
  assert.equal(keepCard({ state: 'running' }, CARD, OTHER), false);
});

test('a card with no job, or a finished one, is rebuilt (its buttons hold the source and option)', () => {
  assert.equal(keepCard(null, CARD, CARD), false);
  assert.equal(keepCard(undefined, CARD, CARD), false);
  for (const state of ['done', 'failed', 'cancelled']) assert.equal(keepCard({ state }, CARD, CARD), false, state);
});
