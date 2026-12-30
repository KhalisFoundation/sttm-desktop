const { test } = require('node:test');
const assert = require('node:assert/strict');
const { resumeVerse } = require('./resume-verse');

const list = [{ verseId: 18 }, { verseId: 19 }, { verseId: 29925 }, { verseId: 29926 }];

test('a Bani opened by hand (no verse asked for) starts at its first line', () => {
  assert.deepEqual(resumeVerse(list, null, 'bani'), { verseId: 18, index: 0 });
  assert.deepEqual(resumeVerse(list, '', 'bani'), { verseId: 18, index: 0 });
});

test('a Bani opened at the pangti being sung starts at that pangti', () => {
  assert.deepEqual(resumeVerse(list, 29925, 'bani'), { verseId: 29925, index: 2 });
});

test('a Bani opened at a pangti this list does not hold never falls back to the first line', () => {
  assert.equal(resumeVerse(list, 777, 'bani'), null);
});

test('a Shabad or ceremony whose verse is not found starts at the first line, as before', () => {
  assert.deepEqual(resumeVerse(list, 777, 'shabad'), { verseId: 18, index: 0 });
  assert.deepEqual(resumeVerse(list, 777, 'ceremony'), { verseId: 18, index: 0 });
});

test('an empty list places nothing', () => {
  assert.equal(resumeVerse([], 18, 'bani'), null);
});
