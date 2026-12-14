// Tests for test/e2e/selector.cjs: the Playwright-style text selectors the
// e2e cases use, split into CSS steps for the Firefox (BiDi) driver.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const { parseSelector } = createRequire(import.meta.url)('./e2e/selector.cjs');

test('plain CSS is one step with no text filter', () => {
  assert.deepEqual(parseSelector('.card .split .main'), [{ css: '.card .split .main', text: null }]);
});

test('CSS :has() stays CSS', () => {
  assert.deepEqual(parseSelector('.card:has(.badge.file)'), [{ css: '.card:has(.badge.file)', text: null }]);
});

test(':text("…") filters the elements the CSS before it matches', () => {
  assert.deepEqual(parseSelector('.card button.link-btn:text("Again")'),
    [{ css: '.card button.link-btn', text: 'Again' }]);
});

test(':has-text("…") followed by a descendant selector makes two steps', () => {
  assert.deepEqual(parseSelector('.card:has(.badge.file):has-text("0:40") .select'), [
    { css: '.card:has(.badge.file)', text: '0:40' },
    { css: ':scope .select', text: null },
  ]);
});

test('text with spaces and dots is kept whole', () => {
  assert.deepEqual(parseSelector('.pop[role=listbox] .item:has-text("MP3 · 192 kbps · Deutsch - dubbed")'),
    [{ css: '.pop[role=listbox] .item', text: 'MP3 · 192 kbps · Deutsch - dubbed' }]);
});

test('a text filter right after another one applies to the same elements', () => {
  assert.deepEqual(parseSelector('.card:has-text("Live"):has-text("0:40")'), [
    { css: '.card', text: 'Live' },
    { css: ':scope', text: '0:40' },
  ]);
});

test('a text filter then a descendant text filter', () => {
  assert.deepEqual(parseSelector('.card:has-text("0:40") button:text("Stop")'), [
    { css: '.card', text: '0:40' },
    { css: ':scope button', text: 'Stop' },
  ]);
});
