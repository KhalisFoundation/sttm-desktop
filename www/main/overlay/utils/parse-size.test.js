const test = require('node:test');
const assert = require('node:assert');
const { parseSize } = require('./parse-size');

const limits = { min: 1, max: 14 };

test('a typed size is kept within the limits', () => {
  assert.strictEqual(parseSize('4.5', limits), 4.5);
  assert.strictEqual(parseSize(' 4,5 ', limits), 4.5);
  assert.strictEqual(parseSize('3.333', limits), 3.33);
  assert.strictEqual(parseSize('0', limits), 1);
  assert.strictEqual(parseSize('-2', limits), 1);
  assert.strictEqual(parseSize('200', limits), 14);
});

test('text that is not a number is no size', () => {
  ['', '  ', '.', '-', 'abc', '3.2.1', '4vh', 'Infinity'].forEach((text) => {
    assert.strictEqual(parseSize(text, limits), null);
  });
});
