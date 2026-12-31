const test = require('node:test');
const assert = require('node:assert');
const { teleprompterLines, currentRow } = require('./teleprompter-lines');

// Stand-ins, not Gurbani: only where each row goes is tested.
const rows = [
  { verseId: 10, verse: '', english: '<h1>Heading</h1>' },
  { verseId: 11, verse: 'row a', visraam: 'marks' },
  { verseId: 12, verse: 'flower' },
  { verseId: 11, verse: 'row a' },
  {},
];

test('only rows with a pangti go to the teleprompter, unchanged and with their own row number', () => {
  assert.deepStrictEqual(
    teleprompterLines(rows, (id) => id === 12),
    [
      { index: 1, text: 'row a', visraam: 'marks' },
      { index: 3, text: 'row a', visraam: undefined },
    ],
  );
});

test('a pangti that comes twice is current where the list marked it', () => {
  assert.strictEqual(currentRow(rows, { 3: 11 }, 11), 3);
});

test('a mark left from the pangti before does not count', () => {
  assert.strictEqual(currentRow(rows, { 2: 12 }, 11), 1);
  assert.strictEqual(currentRow(rows, {}, 99), null);
  assert.strictEqual(currentRow([], {}, null), null);
});
