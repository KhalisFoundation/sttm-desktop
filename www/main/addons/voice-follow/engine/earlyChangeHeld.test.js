// No early pangti change where the voice holds the ends of the pangtis (sung, with no instrument heard):
// follower2 endsHeld. decide() is given heard letters directly, and the clock. Lines are everyday words
// (days, colours, animals, things in a house), never Gurbani.
const test = require('node:test');
const assert = require('node:assert');
const { FollowerV2, heardUnits, setEarlyStop } = require('./follower2');

const LINES = [
  'ਸੋਮਵਾਰ ਮੰਗਲਵਾਰ ਬੁੱਧਵਾਰ ਵੀਰਵਾਰ ਐਤਵਾਰ',
  'ਲਾਲ ਪੀਲਾ ਨੀਲਾ ਚਿੱਟਾ ਭੂਰਾ',
  'ਘੋੜਾ ਬਿੱਲੀ ਕੁੱਤਾ ਹਾਥੀ ਬਾਂਦਰ',
  'ਮੇਜ਼ ਕੁਰਸੀ ਦਰਵਾਜ਼ਾ ਖਿੜਕੀ ਕੰਧ',
  'ਜਨਵਰੀ ਫਰਵਰੀ ਅਪ੍ਰੈਲ ਅਗਸਤ ਦਸੰਬਰ',
  'ਟਮਾਟਰ ਗਾਜਰ ਮੂਲੀ ਪਾਲਕ ਮਟਰ',
  'ਸਕੂਲ ਕਿਤਾਬ ਕਲਮ ਕਾਗਜ਼ ਬਸਤਾ',
].map((text, i) => ({ verseId: 100 + i, text, words: text.split(' ') }));

// Reads the pangtis one after another: the last word is heard for endS seconds before the next one starts.
// Returns, for each, whether the next pangti was up while its last word was still heard.
const read = (f, endS, from = 0, to = LINES.length - 1) => {
  const at = (words, seconds) => {
    f.clock += seconds; // eslint-disable-line no-param-reassign
    const r = f.decide(heardUnits(words.join('')));
    return r ? r.lineIndex : f.cur;
  };
  const early = [];
  for (let i = from; i < to; i += 1) {
    const { words } = LINES[i];
    at(words.slice(0, 2), 0.5);
    at(words.slice(0, 4), 0.5);
    at(words, 0.5);
    early.push(at(words, endS / 2) === i + 1);
    at(LINES[i + 1].words.slice(0, 1), endS / 2);
  }
  return early;
};
const make = () => new FollowerV2(null, LINES, { startAt: true, startLine: 0 });

test.beforeEach(() => setEarlyStop(6)); // early at the first of the last word
test.afterEach(() => setEarlyStop(0));

test('read: every next pangti goes up during the last word', () => {
  assert.deepStrictEqual(read(make(), 1.4), Array(6).fill(true));
});

test('the ends are held: from the fourth pangti on, the next one waits until it is started', () => {
  const f = make();
  assert.deepStrictEqual(read(f, 4), [true, true, true, false, false, false]);
  assert.strictEqual(f.cur, 6); // and it does go up then
});

test('one long end is not singing: a breath, or a pause to turn an Ang', () => {
  const f = make();
  read(f, 1.4, 0, 2);
  read(f, 9, 2, 3);
  assert.deepStrictEqual(read(f, 1.4, 3), [true, true, true]);
});

test('sung, then read: early again once most of the last ends are short', () => {
  const f = make();
  f.ends = [4, 4, 4];
  const early = read(f, 1.4);
  assert.strictEqual(early[0], false);
  assert.strictEqual(early[5], true);
});

test('only the last eight ends count', () => {
  const f = make();
  f.ends = Array(8).fill(4);
  read(f, 1.4);
  assert.strictEqual(f.ends.length, 8);
  assert.strictEqual(f.endsHeld(), false); // six short of eight
});

test('at every stop of Early Verse Change, never early once the ends are held', () => {
  for (let stop = 0; stop <= 8; stop += 1) {
    setEarlyStop(stop);
    const f = make();
    f.ends = Array(8).fill(4);
    assert.deepStrictEqual(read(f, 4), Array(6).fill(false));
  }
});
