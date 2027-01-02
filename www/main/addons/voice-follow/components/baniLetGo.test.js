// node --test: a read Bani let go of when the reader has gone on (baniLetGo.js).
const test = require('node:test');
const assert = require('node:assert');
const { baniLetGo, baniHeardAgain, LET_GO_BANIS, LET_GO_MS, LET_GO_READ } = require('./baniLetGo');

const NOW = 1000000;
// `n` decodes over the last `ms`, those whose index is in `fits` fitting the Bani
const hops = (n, fits = [], ms = LET_GO_MS - 500) =>
  Array.from({ length: n }, (_, i) => ({ t: NOW - ms + (i * ms) / n, fit: fits.includes(i) }));
const long = { read: 60, movedAt: NOW - 60000, shownAt: NOW - 90000 };

// baniLetGo
test('nothing heard fits the finished Bani: search again', () => {
  assert.strictEqual(baniLetGo(2, hops(30), NOW, long), true);
  assert.strictEqual(baniLetGo('2', hops(30), NOW, long), true);
});

test('one or two decodes fitting by chance do not keep it', () => {
  assert.strictEqual(baniLetGo(2, hops(30, [4, 20]), NOW, long), true);
  assert.strictEqual(baniLetGo(2, hops(30, [4, 12, 20]), NOW, long), false);
});

test('a pause is not a reason to leave', () => {
  assert.strictEqual(baniLetGo(2, [], NOW, long), false);
  assert.strictEqual(baniLetGo(2, hops(12), NOW, long), false);
});

test('a Simran after it is not another Bani: the Waheguru slide is for that', () => {
  const w = hops(30);
  w[10].simran = true;
  assert.strictEqual(baniLetGo(2, w, NOW, long), true); // one alone can be a mishearing
  w[25].simran = true;
  assert.strictEqual(baniLetGo(2, w, NOW, long), false);
});

test('the follower moving on, or a Bani just found or back from under a slide, keeps it', () => {
  assert.strictEqual(baniLetGo(2, hops(30), NOW, { ...long, movedAt: NOW - 5000 }), false);
  assert.strictEqual(baniLetGo(2, hops(30), NOW, { ...long, shownAt: NOW - 5000 }), false);
});

test('only the Nitnem Banis read one after another: never a Shabad, the short Anand Sahib, Aarti, Asa Di Vaar, Rehras or Sohila', () => {
  assert.deepStrictEqual(LET_GO_BANIS, [2, 4, 6, 7, 9, 10]);
  [null, undefined, NaN, 21, 22, 23, 90, 1000].forEach((b) =>
    assert.strictEqual(baniLetGo(b, hops(30), NOW, long), false),
  );
});

test('a pauri sung in kirtan is not a reading', () => {
  assert.strictEqual(baniLetGo(2, hops(30), NOW, { ...long, read: LET_GO_READ - 1 }), false);
  assert.strictEqual(baniLetGo(2, hops(30), NOW, { ...long, read: LET_GO_READ }), true);
});

test('decodes from too long ago are not counted', () => {
  assert.strictEqual(baniLetGo(2, hops(30, [], 60000), NOW, long), false);
});

// baniHeardAgain
const lines = Array.from({ length: 100 }, (_, i) => `line${i}`);
const at = 20;
// hears line `n` with score `s`, if it is among the lines listened for
const hears = (n, s) => (heard, among) => ({ s, index: among.indexOf(`line${n}`) });

test('back to the pangti heard in two decodes in a row', () => {
  assert.deepStrictEqual(baniHeardAgain({ lines, at, hits: 0 }, 'x', hears(42, 0.9)), {
    hits: 1,
    line: null,
  });
  assert.deepStrictEqual(baniHeardAgain({ lines, at, hits: 1 }, 'x', hears(42, 0.9)), {
    hits: 2,
    line: 42,
  });
});

test('a weak decode starts the count again', () => {
  const none = { hits: 0, line: null };
  assert.deepStrictEqual(baniHeardAgain({ lines, at, hits: 1 }, 'x', hears(42, 0.6)), none);
  assert.deepStrictEqual(baniHeardAgain({ lines, at, hits: 1 }, '', hears(42, 0.9)), none);
});

test('only near its place: a pangti far on, or long read, is left to the search', () => {
  assert.strictEqual(baniHeardAgain({ lines, at, hits: 1 }, 'x', hears(90, 0.9)).line, null);
  assert.strictEqual(baniHeardAgain({ lines, at, hits: 1 }, 'x', hears(5, 0.9)).line, null);
  assert.strictEqual(baniHeardAgain({ lines, at: 1, hits: 1 }, 'x', hears(0, 0.9)).line, 0);
});
