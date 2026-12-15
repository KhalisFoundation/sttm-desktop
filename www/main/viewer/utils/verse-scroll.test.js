const test = require('node:test');
const assert = require('node:assert');
const { centredTop } = require('./verse-scroll');

test('centredTop puts the pangti in the middle of the box', () => {
  const top = centredTop({
    lineTop: 900,
    lineHeight: 100,
    boxHeight: 600,
    scrollTop: 200,
    maxTop: 5000,
  });
  assert.strictEqual(top, 850);
});

test('centredTop stays at the top for the first pangtis of a list', () => {
  const top = centredTop({
    lineTop: 20,
    lineHeight: 100,
    boxHeight: 600,
    scrollTop: 0,
    maxTop: 5000,
  });
  assert.strictEqual(top, 0);
});

test('centredTop stays inside the list for its last pangtis', () => {
  const top = centredTop({
    lineTop: 550,
    lineHeight: 100,
    boxHeight: 600,
    scrollTop: 4900,
    maxTop: 5000,
  });
  assert.strictEqual(top, 5000);
});

test('centredTop does not move a pangti that is already in the middle', () => {
  const top = centredTop({
    lineTop: 250,
    lineHeight: 100,
    boxHeight: 600,
    scrollTop: 300,
    maxTop: 5000,
  });
  assert.strictEqual(top, 300);
});
