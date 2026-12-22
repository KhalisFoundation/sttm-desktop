// Early pangti change (follower2 setEarlyChange): the choice in the Autopilot menu. No speech
// model here: decide() is given heard letters directly. Lines are everyday words (names of days and months), never
// Gurbani.
const test = require('node:test');
const assert = require('node:assert');
const { FollowerV2, heardUnits, setEarlyChange, earlyChange } = require('./follower2');

const LINES = [
  'ਸੋਮਵਾਰ ਮੰਗਲਵਾਰ ਬੁੱਧਵਾਰ ਵੀਰਵਾਰ ਐਤਵਾਰ',
  'ਜਨਵਰੀ ਫਰਵਰੀ ਮਾਰਚ ਅਪ੍ਰੈਲ ਮਈ',
  'ਜੂਨ ਜੁਲਾਈ ਅਗਸਤ ਸਤੰਬਰ ਅਕਤੂਬਰ',
].map((text, i) => ({ verseId: 100 + i, text, words: text.split(' ') }));
const make = (opts = {}) => {
  const f = new FollowerV2(null, LINES, { startAt: true, startLine: 0, ...opts });
  return f;
};
const hear = (f, s) => f.decide(heardUnits(s.replace(/ /g, '')));

test.afterEach(() => setEarlyChange(0));

test('off by default, and only 1 or 2 turn it on', () => {
  assert.strictEqual(earlyChange(), 0);
  assert.strictEqual(setEarlyChange(1), 1);
  assert.strictEqual(setEarlyChange(2), 2);
  assert.strictEqual(setEarlyChange(7), 0);
  assert.strictEqual(setEarlyChange('x'), 0);
});

test('Normal: the pangti stays until the next one is started', () => {
  const f = make();
  assert.strictEqual(hear(f, 'ਸੋਮਵਾਰ ਮੰਗਲਵਾਰ').lineIndex, 0);
  assert.strictEqual(hear(f, 'ਸੋਮਵਾਰ ਮੰਗਲਵਾਰ ਬੁੱਧਵਾਰ ਵੀਰਵਾਰ ਐਤਵਾਰ').lineIndex, 0);
  assert.strictEqual(hear(f, 'ਬੁੱਧਵਾਰ ਵੀਰਵਾਰ ਐਤਵਾਰ ਜਨ').lineIndex, 1);
});

test('Early: the next pangti goes up during the last word', () => {
  setEarlyChange(1);
  const f = make();
  assert.strictEqual(hear(f, 'ਸੋਮਵਾਰ ਮੰਗਲਵਾਰ').lineIndex, 0);
  assert.strictEqual(hear(f, 'ਸੋਮਵਾਰ ਮੰਗਲਵਾਰ ਬੁੱਧਵਾਰ ਵੀਰਵਾਰ').lineIndex, 0);
  const r = hear(f, 'ਸੋਮਵਾਰ ਮੰਗਲਵਾਰ ਬੁੱਧਵਾਰ ਵੀਰਵਾਰ ਐਤ');
  assert.strictEqual(r.lineIndex, 1);
  assert.strictEqual(r.verseId, 101);
  // its last word is still being heard: the new pangti stands
  assert.strictEqual(hear(f, 'ਮੰਗਲਵਾਰ ਬੁੱਧਵਾਰ ਵੀਰਵਾਰ ਐਤਵਾਰ').lineIndex, 1);
  assert.strictEqual(hear(f, 'ਵੀਰਵਾਰ ਐਤਵਾਰ ਜਨਵਰੀ ਫਰਵਰੀ').lineIndex, 1);
  assert.strictEqual(f.ant, null);
});

test('Earliest: the next pangti goes up during the last two words', () => {
  setEarlyChange(2);
  const f = make();
  assert.strictEqual(hear(f, 'ਸੋਮਵਾਰ ਮੰਗਲਵਾਰ ਬੁੱਧਵਾਰ').lineIndex, 0);
  assert.strictEqual(hear(f, 'ਸੋਮਵਾਰ ਮੰਗਲਵਾਰ ਬੁੱਧਵਾਰ ਵੀਰ').lineIndex, 1);
});

test('a pangti is not left before a fix inside it', () => {
  setEarlyChange(1);
  const f = make();
  // first thing heard is already its last word: no earlier fix inside this pangti
  assert.strictEqual(hear(f, 'ਵੀਰਵਾਰ ਐਤਵਾਰ').lineIndex, 0);
});

test('the reader reads the pangti again: back to it', () => {
  setEarlyChange(1);
  const f = make();
  hear(f, 'ਸੋਮਵਾਰ ਮੰਗਲਵਾਰ');
  assert.strictEqual(hear(f, 'ਸੋਮਵਾਰ ਮੰਗਲਵਾਰ ਬੁੱਧਵਾਰ ਵੀਰਵਾਰ ਐਤ').lineIndex, 1);
  // its first half is heard again, window after window (the usual back rule: 4 windows)
  hear(f, 'ਵੀਰਵਾਰ ਐਤਵਾਰ ਸੋਮਵਾਰ');
  hear(f, 'ਐਤਵਾਰ ਸੋਮਵਾਰ ਮੰ');
  hear(f, 'ਐਤਵਾਰ ਸੋਮਵਾਰ ਮੰਗਲ');
  hear(f, 'ਸੋਮਵਾਰ ਮੰਗਲਵਾਰ');
  const r = hear(f, 'ਸੋਮਵਾਰ ਮੰਗਲਵਾਰ ਬੁੱ');
  assert.strictEqual(r && r.lineIndex, 0);
});

test('a sung Bani is never changed early', () => {
  setEarlyChange(2);
  const f = make({ baniId: 90 });
  hear(f, 'ਸੋਮਵਾਰ ਮੰਗਲਵਾਰ');
  assert.strictEqual(hear(f, 'ਸੋਮਵਾਰ ਮੰਗਲਵਾਰ ਬੁੱਧਵਾਰ ਵੀਰਵਾਰ ਐਤਵਾਰ').lineIndex, 0);
});

test('the last pangti has nothing after it', () => {
  setEarlyChange(1);
  const f = make({ startLine: 2 });
  hear(f, 'ਜੂਨ ਜੁਲਾਈ');
  assert.strictEqual(hear(f, 'ਜੂਨ ਜੁਲਾਈ ਅਗਸਤ ਸਤੰਬਰ ਅਕਤੂਬਰ').lineIndex, 2);
});

test('Aarti is never changed early', () => {
  setEarlyChange(2);
  const f = make({ baniId: 22 });
  hear(f, 'ਸੋਮਵਾਰ ਮੰਗਲਵਾਰ');
  assert.strictEqual(hear(f, 'ਸੋਮਵਾਰ ਮੰਗਲਵਾਰ ਬੁੱਧਵਾਰ ਵੀਰਵਾਰ ਐਤ').lineIndex, 0);
});

test('Akhand Paath follows exactly as with the choice at Normal', () => {
  const heard = [
    'ਸੋਮਵਾਰ ਮੰਗਲਵਾਰ',
    'ਸੋਮਵਾਰ ਮੰਗਲਵਾਰ ਬੁੱਧਵਾਰ ਵੀਰਵਾਰ',
    'ਮੰਗਲਵਾਰ ਬੁੱਧਵਾਰ ਵੀਰਵਾਰ ਐਤ',
    'ਬੁੱਧਵਾਰ ਵੀਰਵਾਰ ਐਤਵਾਰ',
    'ਵੀਰਵਾਰ ਐਤਵਾਰ ਜਨ',
    'ਐਤਵਾਰ ਜਨਵਰੀ ਫਰਵਰੀ ਮਾਰਚ',
    'ਫਰਵਰੀ ਮਾਰਚ ਅਪ੍ਰੈਲ ਮ',
  ];
  const run = (level) => {
    setEarlyChange(level);
    const f = make({ akhand: true });
    return heard.map((s) => {
      const r = hear(f, s);
      return r ? r.lineIndex : null;
    });
  };
  const normal = run(0);
  assert.deepStrictEqual(run(1), normal);
  assert.deepStrictEqual(run(2), normal);
  assert.strictEqual(make({ akhand: true }).ant, null);
});
