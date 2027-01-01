// Guru Sahibaan's names said with Dhan: the slide of that name, in place of Waheguru or of a Shabad that
// is not being sung. What is heard here is the slides' own words.
const test = require('node:test');
const assert = require('node:assert/strict');
const anvaad = require('anvaad-js');
const { diwan, SHABAD, OTHER, SPOKEN, SUNG, userData } = require('./diwan');
const { slideStrings } = require('../../www/main/common/constants/slidedb');
const { sharesNameWords } = require('../../www/main/addons/voice-follow/components/guruNames');
const { readCorpus } = require('../../www/main/addons/voice-follow/engine/retrieval/read-corpus');

const NAMES = slideStrings.dhanguruStrings.map((x) => anvaad.unicode(x.gurmukhi));
const [NANAK, GOBIND_SINGH] = [NAMES[0], NAMES[9]];
const WAHEGURU = `${anvaad.unicode(slideStrings.waheguru)} `.repeat(6).trim();
const NAME_SHABAD = 499; // one of its pangtis has Guru Nanak Dev Ji's name
const GOBIND_SINGH_SHABAD = 30080; // nearly all of its pangtis have Guru Gobind Singh Ji's name
const SPEECH = 'ਸੰਗਤ ਜੀ ਲੰਗਰ ਤਿਆਰ ਹੈ'; // other words than the name, not Gurbani
const opts = { skip: !userData };

test('sharesNameWords: read from the database by verse ID', opts, async () => {
  const by = new Map((await readCorpus(userData)).map((r) => [r.verseId, r]));
  const shares = (id) => sharesNameWords(by.get(id).text);
  assert.equal(shares(201258), true, 'Dhan and Guru');
  assert.equal(shares(204443), true, 'Guru and a name');
  assert.equal(shares(55613), false, 'Guru alone');
  assert.equal(shares(13423), false, 'Dhan alone');
});

test('a name sung: its slide within a few seconds, and the next name its own', opts, async (t) => {
  const { hear, guruUp, why } = await diwan(t);
  const after = await hear(SUNG, 8, NANAK);
  assert.ok(after != null && after <= 4, `after ${after} s`);
  assert.equal(guruUp(), 1);
  await hear(SUNG, 4, GOBIND_SINGH);
  assert.equal(guruUp(), 10);
  assert.deepEqual(why, ['guru']);
});

test('before any Shabad too', opts, async (t) => {
  const { hear, guruUp } = await diwan(t, { shabad: false });
  await hear(SUNG, 6, NAMES[10]);
  assert.equal(guruUp(), 11);
});

test('not over a Shabad the sevadaar opened before Autopilot found one', opts, async (t) => {
  const { driver, hear, why } = await diwan(t, { shabad: false });
  driver.ownShabad('shabad:1');
  await hear(SUNG, 20, NANAK);
  assert.deepEqual(why, []);
});

test('over our seeking slide', opts, async (t) => {
  const { driver, hear, why } = await diwan(t);
  driver.seekingSlide();
  await hear(SUNG, 4, NANAK);
  assert.deepEqual(why, ['guru']);
});

test("not over the sevadaar's slide put over our seeking slide, which stays", opts, async (t) => {
  const { driver, hear, why, downs } = await diwan(t);
  driver.seekingSlide();
  driver.ownSlide();
  await hear(SUNG, 20, NANAK);
  assert.deepEqual(why, []);
  assert.equal(downs(), 0);
});

test('the seeking slide closed by the sevadaar: the name still has its slide', opts, async (t) => {
  const { driver, hear, guruUp } = await diwan(t);
  driver.seekingSlide({ up: false });
  await hear(SUNG, 8, NANAK);
  assert.equal(guruUp(), 1);
});

test('Waheguru sung after the name: the Waheguru slide', opts, async (t) => {
  const { hear, guruUp, slideUp } = await diwan(t);
  await hear(SUNG, 6, NANAK);
  assert.equal(guruUp(), 1);
  await hear(SUNG, 12, WAHEGURU);
  assert.equal(slideUp(), true);
  assert.equal(guruUp(), null);
});

test('the name is over: back to the Shabad', opts, async (t) => {
  const { driver, hear, slideUp } = await diwan(t);
  await hear(SUNG, 6, NANAK);
  assert.equal(slideUp(), true);
  await hear(SUNG, 14);
  assert.equal(slideUp(), false);
  assert.equal(driver.snapshot().current, SHABAD);
});

test('taken down by the sevadaar: not again for these names', opts, async (t) => {
  const { driver, hear } = await diwan(t);
  await hear(SUNG, 6, NANAK);
  driver.dismissSlide();
  assert.equal(await hear(SUNG, 20, NANAK), null);
  await hear(SUNG, 14);
  assert.notEqual(await hear(SUNG, 8, NANAK), null, 'the next time it is said');
});

test(
  'taken down, then Autopilot opens a Shabad: still not again for these names',
  opts,
  async (t) => {
    const { driver, hear, quote } = await diwan(t);
    await hear(SUNG, 6, NANAK);
    driver.dismissSlide();
    await hear(SUNG, 1, NANAK);
    await hear(SUNG, 5);
    assert.notEqual(await quote(OTHER), SHABAD);
    assert.equal(await hear(SUNG, 8, NANAK), null);
  },
);

test("never over the sevadaar's own slide", opts, async (t) => {
  const { driver, hear, why } = await diwan(t);
  driver.ownSlide();
  await hear(SUNG, 20, NANAK);
  assert.deepEqual(why, []);
});

test(
  'in passing while someone speaks: no slide; said again and again: its slide',
  opts,
  async (t) => {
    const { hear, guruUp } = await diwan(t);
    await hear(SPOKEN, 10);
    await hear(SPOKEN, 4, NANAK);
    assert.equal(guruUp(), null);
    await hear(SPOKEN, 4, NANAK);
    assert.equal(guruUp(), 1);
  },
);

test('never during the Ardas', opts, async (t) => {
  const { driver, hear, guruUp } = await diwan(t);
  driver.ardas();
  await hear(SPOKEN, 20, NANAK);
  assert.equal(guruUp(), null);
});

test('the Shabad on screen has the name itself: it stays', opts, async (t) => {
  const { hear, guruUp } = await diwan(t, { shown: NAME_SHABAD });
  await hear(SUNG, 12, NANAK);
  assert.equal(guruUp(), null);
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

test("a Shabad with one Guru Sahib's name: another's still has its slide", opts, async (t) => {
  const { hear, guruUp } = await diwan(t, { shown: GOBIND_SINGH_SHABAD });
  await hear(SUNG, 6, GOBIND_SINGH);
  assert.equal(guruUp(), null);
  await hear(SUNG, 6, NANAK);
  assert.equal(guruUp(), 1);
});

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
