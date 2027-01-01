const test = require('node:test');
const assert = require('node:assert/strict');
const anvaad = require('anvaad-js');
const { diwan, userData, SPOKEN, SUNG } = require('./diwan');
const { slideStrings } = require('../../www/main/common/constants/slidedb');

// Gear menu > "Waheguru slide in pauses": the last pangti stays instead (pauseSlide.js).
const WAHEGURU = 'ਵਾਹਿਗੁਰੂ ਵਾਹਿਗੁਰੂ ਵਾਹਿਗੁਰੂ ਵਾਹਿਗੁਰੂ';
const NANAK = anvaad.unicode(slideStrings.dhanguruStrings[0].gurmukhi);
const INSTRUMENTS = { speech: 0.001, singing: 0.002, music: 0.95, tabla: 0.6 };

test(
  'instruments alone, heard as Waheguru by the speech model: no slide; Simran sung: the slide',
  { skip: !userData },
  async (t) => {
    const { hear, why } = await diwan(t);
    await hear(INSTRUMENTS, 10); // the singing stops
    assert.equal(await hear(INSTRUMENTS, 60, WAHEGURU), null);
    assert.notEqual(await hear(SUNG, 30, WAHEGURU), null);
    assert.deepEqual(why, ['simran']);
  },
);

test(
  'never: the pangti stays in katha, and Autopilot works as under the slide',
  { skip: !userData },
  async (t) => {
    const seen = [];
    for (const autopilotPauseSlide of [0, -1]) {
      const { driver, hear, readOn, why } = await diwan(t, { settings: { autopilotPauseSlide } });
      const up = await hear(SPOKEN, 60);
      assert.equal(up === null, autopilotPauseSlide === -1, `slide after ${up}`);
      const { hold, current } = driver.snapshot();
      await readOn();
      seen.push({ why, hold, current, then: driver.snapshot().current });
    }
    assert.deepEqual(seen[1], seen[0]);
  },
);

test('after 30 s: the slide goes up 30 s later', { skip: !userData }, async (t) => {
  const soon = await (await diwan(t)).hear(SPOKEN, 90);
  const later = await (await diwan(t, { settings: { autopilotPauseSlide: 30 } })).hear(SPOKEN, 90);
  assert.ok(Math.abs(later - soon - 30) <= 1, `${soon} s, then ${later} s`);
});

test(
  'Ardas always has the slide, also over a pangti that was kept',
  { skip: !userData },
  async (t) => {
    const { driver, hear, slideUp } = await diwan(t, { settings: { autopilotPauseSlide: -1 } });
    assert.equal(await hear(SPOKEN, 40), null);
    driver.ardas();
    assert.equal(slideUp(), true);
  },
);

test('never: before any Shabad, Simran still has the slide', { skip: !userData }, async (t) => {
  const { hear } = await diwan(t, { shabad: false, settings: { autopilotPauseSlide: -1 } });
  assert.notEqual(await hear(SUNG, 25, WAHEGURU), null);
});

test(
  "never: a Guru Sahib's name has its slide at once, then the pangti is back",
  { skip: !userData },
  async (t) => {
    const settings = { autopilotPauseSlide: -1 };
    const first = await diwan(t, { settings });
    const after = await first.hear(SUNG, 8, NANAK);
    assert.ok(after != null && after <= 4, `after ${after} s`);
    assert.equal(first.guruUp(), 1);
    await first.hear(SUNG, 30, WAHEGURU);
    assert.equal(first.slideUp(), false);
    await first.hear(SUNG, 8, NANAK); // and again over the kept pangti
    assert.equal(first.guruUp(), 1);
    await first.hear(SUNG, 30);
    assert.equal(first.slideUp(), false);

    const kept = await diwan(t, { settings });
    await kept.hear(SPOKEN, 60); // katha: the pangti is kept
    assert.equal(kept.slideUp(), false);
    const { hold } = kept.driver.snapshot();
    await kept.hear(SPOKEN, 12, `${NANAK} ${NANAK}`);
    assert.equal(kept.guruUp(), 1);
    await kept.hear(SPOKEN, 20);
    assert.equal(kept.slideUp(), false);
    assert.deepEqual(kept.driver.snapshot().hold, hold); // the katha is still going on
    kept.driver.ardas();
    assert.equal(kept.slideUp(), true);
    assert.equal(kept.guruUp(), null);
  },
);
