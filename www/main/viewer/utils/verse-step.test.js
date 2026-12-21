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
