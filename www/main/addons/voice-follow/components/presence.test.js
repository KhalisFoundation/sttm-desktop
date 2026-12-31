const test = require('node:test');
const assert = require('node:assert');
const {
  createPresence,
  ASK_AFTER_MS,
  AKHAND_ASK_AFTER_MS,
  NOTICE_AFTER_MS,
} = require('./presence');

const setup = () => {
  let t = 1000;
  const seen = [];
  const presence = createPresence({ now: () => t, onOutcome: (how, s) => seen.push([how, s]) });
  return {
    presence,
    seen,
    pass: (ms, opts) => {
      t += ms;
      return presence.tick(opts);
    },
  };
};

test('asks after 20 minutes without any use, not before', () => {
  const { pass } = setup();
  assert.strictEqual(pass(ASK_AFTER_MS - 1), '');
  assert.strictEqual(pass(1), 'ask');
});

test('a sevadaar who uses the computer is never asked', () => {
  const { presence, pass, seen } = setup();
  for (let i = 0; i < 20; i += 1) {
    assert.strictEqual(pass(ASK_AFTER_MS - 1), '');
    presence.used();
  }
  assert.deepStrictEqual(seen, []);
});

test('an Akhand Paath is asked about after an hour', () => {
  const { pass } = setup();
  assert.strictEqual(pass(AKHAND_ASK_AFTER_MS - 1, { akhand: true }), '');
  assert.strictEqual(pass(1, { akhand: true }), 'ask');
});

test('waits until there is a pangti to ask about', () => {
  const { pass } = setup();
  assert.strictEqual(pass(ASK_AFTER_MS * 2, { canAsk: false }), '');
  assert.strictEqual(pass(1), 'ask');
});

test('no answer: easier to see and more evidence for a new Shabad, until somebody answers', () => {
  const { presence, pass, seen } = setup();
  pass(ASK_AFTER_MS);
  assert.strictEqual(presence.extraWins(), 0);
  assert.strictEqual(pass(NOTICE_AFTER_MS), 'unanswered');
  assert.strictEqual(presence.extraWins(), 1);
  assert.strictEqual(pass(NOTICE_AFTER_MS - 1), 'unanswered');
  assert.strictEqual(pass(1), 'urgent');
  assert.strictEqual(pass(ASK_AFTER_MS * 5), 'urgent');
  assert.strictEqual(presence.extraWins(), 1);
  presence.answer('yes');
  assert.strictEqual(presence.state(), '');
  assert.strictEqual(presence.extraWins(), 0);
  assert.deepStrictEqual(seen, [
    ['ignored', NOTICE_AFTER_MS / 1000],
    ['yes', (NOTICE_AFTER_MS * 2 + ASK_AFTER_MS * 5) / 1000],
  ]);
  assert.strictEqual(pass(ASK_AFTER_MS - 1), ''); // the 20 minutes start again
  assert.strictEqual(pass(1), 'ask');
});

test('moving the mouse is not an answer', () => {
  const { presence, pass } = setup();
  pass(ASK_AFTER_MS);
  presence.used();
  assert.strictEqual(pass(1000), 'ask');
  assert.strictEqual(presence.usedWithin(3000), true);
});

test('Stop takes the question away; without one there is nothing to report', () => {
  const { presence, pass, seen } = setup();
  presence.end();
  assert.deepStrictEqual(seen, []);
  pass(ASK_AFTER_MS);
  pass(5000);
  presence.end();
  assert.strictEqual(presence.state(), '');
  assert.deepStrictEqual(seen, [['stopped', 5]]);
});
