const test = require('node:test');
const assert = require('node:assert');
const { pickEnglish, pickTeeka } = require('./translation-source');

test('the chosen source is used when it has text', () => {
  assert.strictEqual(pickEnglish({ en: { bdb: 'a', ms: 'b', ssk: 'c' } }, 'ssk'), 'c');
  assert.strictEqual(pickTeeka({ pu: { bdb: 'a', ft: 'b' } }, 'ft'), 'b');
});

test('a chosen source with no text falls back to one that has it, in the overlay order', () => {
  assert.strictEqual(pickEnglish({ en: { bdb: '', ms: 'b', ssk: 'c' } }, 'bdb'), 'b');
  assert.strictEqual(pickEnglish({ en: { bdb: null, ssk: 'c' } }, 'pss'), 'c');
  assert.strictEqual(pickEnglish({ en: { bdb: 'a' } }, 'pss'), 'a');
  assert.strictEqual(pickTeeka({ pu: { bdb: '', ss: 'b', ms: 'c' } }, 'ft'), 'b');
});

test('nothing to show is an empty text, never an error', () => {
  [undefined, null, {}, { en: null, pu: null }, { en: {}, pu: {} }].forEach((t) => {
    assert.strictEqual(pickEnglish(t, 'bdb'), '');
    assert.strictEqual(pickTeeka(t, 'bdb'), '');
  });
});
