const test = require('node:test');
const assert = require('node:assert');
const {
  ARDAS_READ_LINES,
  ARDAS_READ_MS,
  createArdasRead,
  ardasReadSeen,
  ardasReadCount,
} = require('./ardasRead');

// Shabad and verse IDs only: no Gurbani text is needed to test this rule.
test('one pangti said during the Ardas never ends the hold, however often it is heard', () => {
  const s = createArdasRead();
  for (let i = 0; i < 20; i += 1) assert.equal(ardasReadSeen(s, 100, 5001, i * 3000), false);
  assert.equal(ardasReadCount(s, 100), 1);
});

test('a couplet said during the Ardas (two pangtis) does not end the hold', () => {
  const s = createArdasRead();
  assert.equal(ardasReadSeen(s, 100, 5001, 0), false);
  assert.equal(ardasReadSeen(s, 100, 5002, 4000), false);
  assert.equal(ardasReadSeen(s, 100, 5001, 8000), false);
  assert.equal(ardasReadSeen(s, 100, 5002, 12000), false);
});

test('a reading (Sri Hukamnama Sahib, a paath) ends the hold at its third different pangti', () => {
  const s = createArdasRead();
  assert.equal(ARDAS_READ_LINES, 3);
  assert.equal(ardasReadSeen(s, 200, 7001, 0), false);
  assert.equal(ardasReadSeen(s, 200, 7002, 8000), false);
  assert.equal(ardasReadSeen(s, 200, 7003, 16000), true);
});

test('pangtis of different Shabads do not add up', () => {
  const s = createArdasRead();
  assert.equal(ardasReadSeen(s, 100, 5001, 0), false);
  assert.equal(ardasReadSeen(s, 200, 7001, 5000), false);
  assert.equal(ardasReadSeen(s, 300, 9001, 10000), false);
  assert.equal(ardasReadSeen(s, 100, 5002, 15000), false);
});

test('pangtis heard long apart are separate quotes, not a reading', () => {
  const s = createArdasRead();
  assert.equal(ardasReadSeen(s, 100, 5001, 0), false);
  assert.equal(ardasReadSeen(s, 100, 5002, 10000), false);
  assert.equal(ardasReadSeen(s, 100, 5003, ARDAS_READ_MS + 10001), false);
  assert.equal(ardasReadCount(s, 100), 1);
});

test('a candidate without a Shabad or a pangti never ends the hold', () => {
  const s = createArdasRead();
  assert.equal(ardasReadSeen(s, null, 5001, 0), false);
  assert.equal(ardasReadSeen(s, 100, undefined, 0), false);
  assert.equal(ardasReadCount(s, 100), 0);
});

test('a Bani being read counts by its own pangtis too', () => {
  const s = createArdasRead();
  assert.equal(ardasReadSeen(s, 'bani:2', 1, 0), false);
  assert.equal(ardasReadSeen(s, 'bani:2', 2, 5000), false);
  assert.equal(ardasReadSeen(s, 'bani:2', 3, 10000), true);
});
