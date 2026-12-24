const test = require('node:test');
const assert = require('node:assert');
const { centredTop, isFar, ease } = require('./verse-scroll');

test('a pangti is placed in the middle of the screen', () => {
  // 100 tall, 700 below the top of an 800 screen, list scrolled to 1000.
  const top = centredTop({
    lineTop: 700,
    lineHeight: 100,
    boxHeight: 800,
    scrollTop: 1000,
    maxTop: 5000,
  });
  assert.strictEqual(top, 1350); // its top is then 350 down: (800 - 100) / 2
});

test('the first pangti of a Shabad leaves the list at its top', () => {
  const top = centredTop({
    lineTop: 0,
    lineHeight: 200,
    boxHeight: 800,
    scrollTop: 0,
    maxTop: 3000,
  });
  assert.strictEqual(top, 0);
});

test('the last pangti stops at the end of the list', () => {
  const top = centredTop({
    lineTop: 600,
    lineHeight: 200,
    boxHeight: 800,
    scrollTop: 2900,
    maxTop: 3000,
  });
  assert.strictEqual(top, 3000);
});

test('a pangti taller than the screen starts at the top of it', () => {
  const top = centredTop({
    lineTop: 300,
    lineHeight: 900,
    boxHeight: 800,
    scrollTop: 100,
    maxTop: 3000,
  });
  assert.strictEqual(top, 400);
});

test('a step glides, a jump of more than a screen and a half does not', () => {
  assert.strictEqual(isFar(0, 400, 800), false);
  assert.strictEqual(isFar(0, 1200, 800), false);
  assert.strictEqual(isFar(0, 1201, 800), true);
  assert.strictEqual(isFar(3000, 0, 800), true);
});

test('the glide starts and stops gently and ends exactly at its place', () => {
  assert.strictEqual(ease(0), 0);
  assert.strictEqual(ease(1), 1);
  assert.strictEqual(ease(0.5), 0.5);
  assert.ok(ease(0.1) < 0.1);
  assert.ok(ease(0.9) > 0.9);
  for (let t = 0; t < 1; t += 0.05) assert.ok(ease(t + 0.05) >= ease(t));
});
