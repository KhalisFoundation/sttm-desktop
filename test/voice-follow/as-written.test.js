// A pangti is compared exactly as the database writes it: read in place, no letter taken apart or
// exchanged. The lines here are everyday words (city, news, bazaar, newspaper), never Gurbani.
const test = require('node:test');
const assert = require('node:assert/strict');

const ENGINE = '../../www/main/addons/voice-follow/engine';
const { wordsOf, isIgnored, heardSpelling } = require(`${ENGINE}/compared`);
const { TextIndex } = require(`${ENGINE}/retrieval/text-index`);
const { FollowerV2, heardUnits } = require(`${ENGINE}/follower2`);

// ਸ਼ ਖ਼ ਜ਼ as one character each, as the database writes them
const CITY = '\u0a36\u0a39\u0a3f\u0a30';
const NEWS = '\u0a59\u0a2c\u0a30';
const BAZAAR = '\u0a2c\u0a3e\u0a5b\u0a3e\u0a30';
const PAPER = '\u0a05\u0a59\u0a2c\u0a3e\u0a30';
const DAYS = 'ਸੋਮਵਾਰ ਮੰਗਲਵਾਰ ਬੁੱਧਵਾਰ';
const NUKTA = '\u0a3c';

test('the words of a line are parts of the line exactly as written', () => {
  const line = `${CITY} ${NEWS} । ${BAZAAR} ॥੧॥ ${PAPER}॥`;
  assert.deepEqual(wordsOf(line, isIgnored), [CITY, NEWS, BAZAAR, PAPER]);
  assert.deepEqual(wordsOf('', isIgnored), []);
  assert.deepEqual(wordsOf(undefined, isIgnored), []);
  assert.deepEqual(wordsOf(CITY, isIgnored), [CITY]);
});

test('a line written with nukta letters is found, with the nukta heard or not', () => {
  const index = new TextIndex([
    { shabadId: 1, verseId: 11, text: DAYS },
    { shabadId: 2, verseId: 22, text: `${CITY} ${NEWS} ${BAZAAR} ॥` },
  ]);
  const spelled = heardSpelling(`${CITY} ${NEWS} ${BAZAAR}`); // the letter, then its nukta
  const notHeard = Array.from(spelled).filter((ch) => ch !== NUKTA); // the model missed the nuktas
  [spelled, notHeard.join('')].forEach((heard) => {
    const [top] = index.search(heard);
    assert.equal(top.verseId, 22);
    assert.ok(top.score > 0.99);
  });
});

test('of two lines that match equally, the first in the database is kept', () => {
  const plain = Array.from(heardSpelling(`${NEWS} ${BAZAAR}`)).filter((ch) => ch !== NUKTA);
  const index = new TextIndex([
    { shabadId: 1, verseId: 11, text: `${NEWS} ${BAZAAR}` },
    { shabadId: 1, verseId: 12, text: plain.join('') },
    { shabadId: 2, verseId: 21, text: DAYS },
  ]);
  assert.equal(index.search(`${plain.join('')}`)[0].verseId, 12); // word for word
  assert.equal(index.search(heardSpelling(NEWS + BAZAAR))[0].verseId, 11);
});

test('the follower keeps each letter of a line as written and still matches what is heard', () => {
  const lines = [DAYS, `${CITY} ${NEWS} ${BAZAAR} ${PAPER}`].map((text, i) => ({
    verseId: 100 + i,
    text,
    words: text.split(' '),
  }));
  const f = new FollowerV2(null, lines, { startAt: true, startLine: 0 });
  const letters = Array.from(f.text.code);
  [0x0a36, 0x0a59, 0x0a5b].forEach((cp) => assert.ok(letters.includes(cp)));
  const heard = heardUnits(`${CITY}${NEWS}${BAZAAR}${PAPER}`);
  for (let i = 0; i < 4; i += 1) f.decide(heard);
  assert.equal(f.cur, 1);
});
