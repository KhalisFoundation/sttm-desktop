const test = require('node:test');
const assert = require('node:assert');
const { stepTop, TOP_MARGIN } = require('./verse-step');

// Box 600 px tall, list scrolled to 1000, can scroll to 5000.
const box = { boxHeight: 600, scrollTop: 1000, maxTop: 5000 };

test('a pangti with its translations that fits is centred as a whole', () => {
  // Block 300 px tall, 650 px below the box top: its middle lands in the box middle.
  const top = stepTop({ ...box, blockTop: 650, blockHeight: 300 });
  assert.strictEqual(top, 1000 + 650 - 150);
  // After the scroll the block spans 150..450 of the 600 px box: fully on screen.
  const blockTopAfter = 1000 + 650 - top;
  assert.ok(blockTopAfter >= 0 && blockTopAfter + 300 <= 600);
});

test('a pangti taller than the screen starts at the top, so the Gurbani line shows', () => {
  const top = stepTop({ ...box, blockTop: 400, blockHeight: 900 });
  assert.strictEqual(top, 1000 + 400 - TOP_MARGIN);
});

test('the next pangti fits under the one being read: both are fully on screen', () => {
  // 250 + 250 in 600: centred, the next one would end at 675, so both move up by 75.
  const top = stepTop({ ...box, blockTop: 400, blockHeight: 250, nextHeight: 250 });
  const at = 1000 + 400 - top;
  assert.strictEqual(at, 100);
  assert.strictEqual(at + 250 + 250, 600);
});

test('short pangtis stay in the middle, with the next one already on screen', () => {
  const top = stepTop({ ...box, blockTop: 400, blockHeight: 100, nextHeight: 100 });
  assert.strictEqual(1000 + 400 - top, 250);
});

test('two pangtis that do not fit together: the one being read is whole, at the top', () => {
  const top = stepTop({ ...box, blockTop: 400, blockHeight: 380, nextHeight: 380 });
  assert.strictEqual(1000 + 400 - top, TOP_MARGIN);
});

test('stepping forward never scrolls back up, whatever the heights', () => {
  for (let a = 60; a <= 900; a += 60)
    for (let b = 60; b <= 900; b += 60)
      for (let c = 0; c <= 900; c += 60) {
        const first = stepTop({ ...box, blockTop: 400, blockHeight: a, nextHeight: b });
        const blockTop = 1000 + 400 + a - first;
        const second = stepTop({
          ...box,
          scrollTop: first,
          blockTop,
          blockHeight: b,
          nextHeight: c,
        });
        assert.ok(second >= first, `${a} ${b} ${c}`);
      }
});

test('never scrolls past the start or end of the list', () => {
  assert.strictEqual(stepTop({ ...box, scrollTop: 0, blockTop: 10, blockHeight: 200 }), 0);
  assert.strictEqual(stepTop({ ...box, scrollTop: 4900, blockTop: 500, blockHeight: 200 }), 5000);
});

test('one place per pangti: placing again from there does not move', () => {
  const first = stepTop({ ...box, blockTop: 650, blockHeight: 300 });
  // Measured again after the scroll, the block is at 150 in the box.
  const again = stepTop({ ...box, scrollTop: first, blockTop: 150, blockHeight: 300 });
  assert.strictEqual(again, first);
});
