// Guru Sahibaan's names and the Shabads that have them, the names by their sound, and the panel's list. The
// rest is in guru-names.test.js.
const test = require('node:test');
const assert = require('node:assert/strict');
const anvaad = require('anvaad-js');
const { diwan, SHABAD, OTHER, SUNG, userData } = require('./diwan');
const { slideStrings } = require('../../www/main/common/constants/slidedb');
const { readCorpus } = require('../../www/main/addons/voice-follow/engine/retrieval/read-corpus');

const NAMES = slideStrings.dhanguruStrings.map((x) => anvaad.unicode(x.gurmukhi));
const [NANAK, GOBIND_SINGH] = [NAMES[0], NAMES[9]];
const NAME_SHABAD = 499; // one of its pangtis has Guru Nanak Dev Ji's name
const GOBIND_SINGH_SHABAD = 30080; // nearly all of its pangtis have Guru Gobind Singh Ji's name
const SPEECH = 'ਸੰਗਤ ਜੀ ਲੰਗਰ ਤਿਆਰ ਹੈ'; // other words than the name, not Gurbani
const opts = { skip: !userData };

test('the Shabad on screen has the name itself: it stays', opts, async (t) => {
  const { hear, guruUp } = await diwan(t, { shown: NAME_SHABAD });
  await hear(SUNG, 12, NANAK);
  assert.equal(guruUp(), null);
});

test('a pangti with the name in another spelling is sung: no slide over it', opts, async (t) => {
  const corpus = await readCorpus(userData);
  // [verse ID, whose name]: each was not listed once, and the slide came up over the pangti
  const verses = [
    [59199, 3],
    [59275, 3],
    [7878, 0],
    [13491, 0],
  ];
  for (let v = 0; v < verses.length; v += 1) {
    const [verseId, guru] = verses[v];
    const { shabadId, text } = corpus.find((r) => r.verseId === verseId);
    const fits = NAMES.map((_, i) => +(i === guru));
    /* eslint-disable no-await-in-loop */
    const { hear, downs, guruUp } = await diwan(t, { shown: shabadId });
    for (let round = 0; round < 3; round += 1) {
      for (let to = 0; to < 9; to += 0.5) {
        // the pangti for 4 s, then instruments for 5 s
        await hear(SUNG, 0.5, to < 4 ? text : '', [{ dhan: false, from: to + 1.2, to, fits }]);
        assert.equal(guruUp(), null, `over pangti ${verseId}`);
      }
    }
    assert.equal(downs(), 0);
    /* eslint-enable no-await-in-loop */
  }
});

test('no other Shabad opens over the name, and it opens once the name is over', opts, async (t) => {
  const { hear, quote } = await diwan(t);
  await hear(SUNG, 6, NANAK);
  assert.equal(await quote(OTHER), SHABAD);
  await hear(SUNG, 14);
  assert.notEqual(await quote(OTHER), SHABAD);
});

test('only the name heard: no Shabad that has it opens, until its pangti is', opts, async (t) => {
  const { hear, quote } = await diwan(t);
  const rows = (await readCorpus(userData)).filter((r) => r.shabadId === GOBIND_SINGH_SHABAD);
  await hear(SUNG, 3, GOBIND_SINGH);
  assert.equal(await quote(GOBIND_SINGH_SHABAD, 2), SHABAD);
  await hear(SUNG, 2, `${GOBIND_SINGH} ${SPEECH}`); // other words are not its pangti
  assert.equal(await quote(GOBIND_SINGH_SHABAD, 2), SHABAD);
  await hear(SUNG, 2, rows[2].text);
  assert.notEqual(await quote(GOBIND_SINGH_SHABAD, 2), SHABAD);
});

test('part of a long pangti with the name is heard: its Shabad opens', opts, async (t) => {
  // As a slow singer's pangti is heard: no transcript has all of it.
  const { text } = (await readCorpus(userData)).find((r) => r.verseId === 59199);
  const words = text.split(' ');
  const part = words.slice(0, Math.ceil(words.length * 0.6)).join(' '); // whole words of it
  const fits = NAMES.map((_, i) => +(i === 3));
  const { hear, quote } = await diwan(t);
  await hear(SUNG, 2, part, [{ dhan: false, from: 1.2, to: 0, fits }]);
  const shown = await quote(5394, 13); // that very pangti
  assert.notEqual(shown, SHABAD);
});

test("a Shabad with one Guru Sahib's name: another's still has its slide", opts, async (t) => {
  const { hear, guruUp } = await diwan(t, { shown: GOBIND_SINGH_SHABAD });
  await hear(SUNG, 6, GOBIND_SINGH);
  assert.equal(guruUp(), null);
  await hear(SUNG, 6, NANAK);
  assert.equal(guruUp(), 1);
});

test(
  'the Shabad on screen has the name, and the name alone is sung: its slide, until a pangti',
  opts,
  async (t) => {
    const rows = (await readCorpus(userData)).filter((r) => r.shabadId === GOBIND_SINGH_SHABAD);
    const fits = NAMES.map((_, i) => +(i === 9));
    // seconds of it, the name said once every 5 s, with no Dhan, and text as what the words are
    const sing = async ({ hear }, seconds, text) => {
      for (let i = 0; i < seconds * 2; i += 1) {
        const to = (i % 10) / 2;
        // eslint-disable-next-line no-await-in-loop
        await hear(SUNG, 0.5, text, [{ dhan: false, from: to + 1.2, to, fits }]);
      }
    };
    const pangti = await diwan(t, { shown: GOBIND_SINGH_SHABAD });
    await sing(pangti, 40, rows[2].text); // its own pangti, which has the name
    assert.equal(pangti.guruUp(), null);
    const jaap = await diwan(t, { shown: GOBIND_SINGH_SHABAD });
    await sing(jaap, 24, GOBIND_SINGH);
    assert.equal(jaap.guruUp(), 10);
    await sing(jaap, 20, GOBIND_SINGH);
    assert.equal(jaap.downs(), 0);
    await sing(jaap, 6, rows[2].text);
    assert.equal(jaap.downs(), 1);
  },
);

test('the names by their sound, whatever the text says', opts, async (t) => {
  const { hear, guruUp, why } = await diwan(t);
  const heard = (guru) => [
    { dhan: true, from: 1.2, to: 0.2, fits: NAMES.map((_, i) => +(i === guru)) },
  ];
  await hear(SUNG, 4, SPEECH, heard(2));
  assert.equal(guruUp(), 3);
  await hear(SUNG, 4, NANAK, []); // in the text only
  assert.equal(guruUp(), 3);
  await hear(SUNG, 4, SPEECH, heard(8));
  assert.equal(guruUp(), 9);
  assert.deepEqual(why, ['guru']);
});

test('not listed while searching, over a Shabad the sevadaar opened', opts, async (t) => {
  const { driver, hear, guruUp } = await diwan(t, { shabad: false });
  driver.ownShabad('shabad:1');
  await hear(SUNG, 3, NANAK);
  assert.equal(driver.snapshot().named, null);
  driver.pickName(0);
  assert.equal(guruUp(), null);
});

test('listed as soon as it is heard, before its slide', opts, async (t) => {
  const { driver, hear, guruUp } = await diwan(t);
  assert.equal(driver.snapshot().named, null);
  await hear(SUNG, 1, NANAK);
  assert.equal(guruUp(), null);
  assert.equal(driver.snapshot().named, 0);
  await hear(SUNG, 10);
  assert.equal(driver.snapshot().named, null);
});

test('listed, not where the Shabad on screen has the name itself', opts, async (t) => {
  const { driver, hear } = await diwan(t, { shown: NAME_SHABAD });
  await hear(SUNG, 4, NANAK);
  assert.equal(driver.snapshot().named, null);
});

test('chosen from the list: its slide at once, and back to the Shabad after', opts, async (t) => {
  const { driver, hear, guruUp, slideUp } = await diwan(t);
  await hear(SUNG, 1, NANAK);
  driver.pickName(0);
  assert.equal(guruUp(), 1);
  await hear(SUNG, 14);
  assert.equal(slideUp(), false);
  assert.equal(driver.snapshot().current, SHABAD);
});

test("chosen from the list over the sevadaar's own slide", opts, async (t) => {
  const { driver, hear, guruUp, why } = await diwan(t);
  driver.ownSlide();
  await hear(SUNG, 6, NANAK);
  assert.deepEqual(why, []);
  driver.pickName(driver.snapshot().named);
  assert.equal(guruUp(), 1);
});

test('not listed, and not put up, over what the sevadaar opened', opts, async (t) => {
  const { driver, hear, guruUp } = await diwan(t);
  await hear(SUNG, 1, NANAK);
  assert.equal(driver.snapshot().named, 0);
  driver.ownShabad('shabad:1');
  driver.pickName(0); // the row was still there
  assert.equal(guruUp(), null);
  await hear(SUNG, 3, NANAK);
  assert.equal(driver.snapshot().named, null);
});
