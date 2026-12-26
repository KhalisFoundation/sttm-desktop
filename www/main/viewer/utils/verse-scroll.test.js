const test = require('node:test');
const assert = require('node:assert');
const { topOfScreen, centerOfScreen, isFar, ease } = require('./verse-scroll');

const box = { boxHeight: 800, scrollTop: 1000, maxTop: 5000, offset: 20 };

test('a pangti is placed at the top of the screen, where the first one sits', () => {
  const top = topOfScreen({ ...box, rowTop: 700, rowHeight: 100 });
  assert.strictEqual(1000 + 700 - top, 20);
});

test('two pangtis that fit the screen are both on it, whichever is being read', () => {
  for (let height = 60; height <= 390; height += 30) {
    const top = topOfScreen({ ...box, rowTop: 400, rowHeight: height });
    const at = 1000 + 400 - top;
    assert.ok(at >= 0 && at + 2 * height <= 800, `${height}`);
  }
});

test('the first pangti of a Shabad leaves the list at its top', () => {
  assert.strictEqual(topOfScreen({ ...box, scrollTop: 0, rowTop: 20, rowHeight: 200 }), 0);
});

test('the last pangti stops at the end of the list', () => {
  const top = topOfScreen({ ...box, scrollTop: 2900, maxTop: 3000, rowTop: 600, rowHeight: 200 });
  assert.strictEqual(top, 3000);
});

test('a pangti that does not fit under the space above it moves up, never past the top', () => {
  const nearly = topOfScreen({ ...box, offset: 100, rowTop: 300, rowHeight: 750 });
  assert.strictEqual(1000 + 300 - nearly, 50);
  const taller = topOfScreen({ ...box, offset: 100, rowTop: 300, rowHeight: 900 });
  assert.strictEqual(1000 + 300 - taller, 0);
});

test('center: the Gurbani line is in the middle; the ends of the list and a tall line hold', () => {
  const line = { ...box, lineTop: 700, lineHeight: 100 };
  assert.strictEqual(centerOfScreen(line), 1350); // its top is then 350 down: (800 - 100) / 2
  assert.strictEqual(centerOfScreen({ ...line, scrollTop: 0, lineTop: 20 }), 0);
  assert.strictEqual(centerOfScreen({ ...line, scrollTop: 4900 }), 5000);
  assert.strictEqual(centerOfScreen({ ...line, lineTop: 300, lineHeight: 900 }), 1300);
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
