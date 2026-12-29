// Katha while a Shabad is on screen: what the sevadaar chooses stays there until the speaking is over.
// The speech-or-singing classifier is scripted, so no model is needed: this tests what the component
// does with what it hears.
const test = require('node:test');
const assert = require('node:assert/strict');
const Module = require('node:module');

// There is no Electron here: what app modules ask it for as they load (as in test/ci/replay.js).
const nothing = () => {};
const app = { getPath: () => process.env.VF_BANIDB_USER_DATA, getVersion: () => 'test' };
const ipcRenderer = {
  send: nothing,
  on: nothing,
  removeListener: nothing,
  invoke: async () => null,
};
const remote = { app, require: () => ({ store: { get: () => null, set: nothing } }) };
const load = Module._load;
Module._load = function loadForTest(request, ...rest) {
  if (request === 'electron') return { app, ipcRenderer, remote, shell: {} };
  if (request === '@electron/remote') return remote;
  return load.call(this, request, ...rest);
};

const { createDriver } = require('./component-driver');
const { readCorpus } = require('./canonical-corpus');

const userData = process.env.VF_BANIDB_USER_DATA;
const SHABAD = 4721;
const OTHER = 333375; // a pangti of this Shabad is quoted in the katha
const SPOKEN = { speech: 0.9, singing: 0, music: 0 };
const SUNG = { speech: 0, singing: 0.9, music: 0.9 };

let corpus; // read once for all the tests
async function diwan(t, { shabad = true } = {}) {
  corpus = corpus || readCorpus(userData);
  const all = await corpus;
  const rows = all.filter((x) => x.shabadId === SHABAD);
  const verses = [...new Set(rows.map((x) => x.verseId))].sort((a, b) => a - b);
  const engine = require('../../www/main/addons/voice-follow/engine');
  const { speechMusic } = engine;
  let sound = SUNG;
  let words = null; // what the speech model hears
  let saying = null; // { line, words }: said along this pangti, a word at a time, for so many words
  const scripted = async (lines) => ({
    cur: 0,
    verseIds: lines.map((l) => l.verseId),
    adopt: () => true,
    seek: () => true,
    push: async () => {
      if (!saying || saying.word >= saying.words) return null; // speaking: the follower does not move on
      saying.word += 1;
      return { lineIndex: saying.line, wordIndex: saying.word, confidence: 0.95 };
    },
  });
  const own = {
    ready: engine.ready,
    isReady: engine.isReady,
    createRecognizer: engine.createRecognizer,
    createFollower: engine.createFollower,
    createPaathFollower: engine.createPaathFollower,
  };
  Object.assign(engine, {
    ready: async () => {},
    isReady: () => true,
    createRecognizer: async () => ({
      push: async () => words && { text: words, audioSec: 0.5 },
      createFinder: () => ({ look: async () => null }),
    }),
    createFollower: scripted,
    createPaathFollower: scripted,
  });
  // (Not put back: the real one's threads keep Node open.)
  Object.assign(speechMusic, {
    ensure: async () => true,
    loaded: () => true,
    classify: async () => sound,
  });
  const slides = [];
  let now = 0;
  const driver = await createDriver({
    userData,
    replay: true,
    onEvent: (e) => e.type === 'seeking' && slides.push({ t: now, up: e.visible }),
  });
  t.after(async () => {
    await driver.stop();
    Object.assign(engine, own);
  });
  await driver.start();
  // Hears this for some seconds; how long until the slide went up in that time, or null.
  const hear = async (what, seconds, text = null) => {
    sound = what;
    words = text;
    const from = now;
    const seen = slides.length;
    for (let i = 0; i < seconds * 2; i += 1) {
      now += 0.5;
      // louder and softer, as a voice is: a steady level would be a quiet room's
      await driver.push(new Float32Array(8000).fill(i % 4 ? 0.1 : 0.002), now);
    }
    const up = slides.slice(seen).find((e) => e.up);
    return up ? up.t - from : null;
  };
  if (shabad) {
    await driver.lock({
      shabadId: SHABAD,
      verseId: verses[1],
      verse: rows.find((x) => x.verseId === verses[1]).ascii,
    });
    await hear(SUNG, 25);
  }
  // The switch judge settles on another Shabad, though none of its pangtis was clearly heard.
  const quote = async (shabadId = OTHER, line = 0) => {
    const found = all.filter((x) => x.shabadId === shabadId);
    const { verseId, ascii } = found[line];
    await driver.lock({ shabadId, verseId, verse: ascii });
    return driver.snapshot().current;
  };
  const say = (line, count) => {
    saying = { line, words: count, word: 0 };
  };
  // Another Shabad's pangtis are found one after the other, until it opens.
  const readOn = async () => {
    const before = driver.snapshot().current;
    for (let line = 0; line < 5 && driver.snapshot().current === before; line += 1) {
      await quote(OTHER, line);
      if (driver.snapshot().current === before) await hear(SPOKEN, 4);
    }
    assert.equal(driver.snapshot().current, 'bani:1000');
  };
  return { driver, verses, hear, quote, say, readOn };
}

test('the slide goes up soon after someone starts speaking', { skip: !userData }, async (t) => {
  const { hear } = await diwan(t);
  const after = await hear(SPOKEN, 30);
  assert.ok(after != null && after < 20, `after ${after} s`);
});

test(
  'a slide taken down stays down, also once the katha hold is on',
  { skip: !userData },
  async (t) => {
    const { driver, hear } = await diwan(t);
    assert.notEqual(await hear(SPOKEN, 50), null);
    assert.equal(driver.snapshot().hold, 'talk', 'the 30 s katha check has come on too');
    driver.dismissSlide();
    assert.equal(await hear(SPOKEN, 60), null, 'the slide came back over their pangti');
    await hear(SUNG, 40);
    assert.notEqual(await hear(SPOKEN, 40), null, 'the next katha has the slide again');
  },
);

test('a slide taken down before the hold stays down', { skip: !userData }, async (t) => {
  const { driver, hear } = await diwan(t);
  assert.notEqual(await hear(SPOKEN, 20), null);
  assert.equal(driver.snapshot().hold, null);
  driver.dismissSlide();
  assert.equal(await hear(SPOKEN, 60), null);
});

test(
  'a pangti the sevadaar moves to while someone speaks stays',
  { skip: !userData },
  async (t) => {
    const { driver, verses, hear } = await diwan(t);
    assert.equal(await hear(SPOKEN, 8), null);
    driver.chooseLine(verses[2]);
    assert.equal(await hear(SPOKEN, 60), null);
  },
);

test('their own slide closed again: back to the Shabad', { skip: !userData }, async (t) => {
  const { driver, hear } = await diwan(t);
  assert.notEqual(await hear(SPOKEN, 20), null);
  driver.ownSlide();
  await hear(SPOKEN, 10);
  driver.dismissSlide();
  assert.equal(await hear(SPOKEN, 60), null);
});

test('a pangti quoted does not replace what the sevadaar chose', { skip: !userData }, async (t) => {
  const { driver, verses, hear, quote } = await diwan(t);
  await hear(SPOKEN, 8);
  driver.chooseLine(verses[2]);
  await hear(SPOKEN, 10);
  assert.equal(await quote(), SHABAD);
  await hear(SUNG, 12);
  assert.notEqual(await quote(), SHABAD, 'kirtan again: Shabads are found as always');
});

test('katha: no weak match, with the slide up or down', { skip: !userData }, async (t) => {
  const { driver, hear, quote } = await diwan(t);
  await hear(SPOKEN, 20);
  assert.equal(await quote(), SHABAD, 'under the slide');
  // Its pangtis are read one after the other: shown, and the slide is down.
  for (let line = 0; line < 5; line += 1) {
    await quote(OTHER, line);
    await hear(SPOKEN, 4);
    if (driver.snapshot().current !== SHABAD) break;
  }
  const shown = driver.snapshot().current;
  assert.notEqual(shown, SHABAD, 'read on');
  assert.equal(await quote(SHABAD), shown, 'before the slide is back');
});

test('a Bani just opened is given longer before the slide', { skip: !userData }, async (t) => {
  const { hear, readOn } = await diwan(t);
  await hear(SPOKEN, 20);
  await readOn();
  const after = await hear(SPOKEN, 25);
  assert.ok(after >= 11 && after < 20, `after ${after} s`);
});

test(
  'Simran before any Shabad, then a Bani read: the first Shabad is not held back',
  { skip: !userData },
  async (t) => {
    const { driver, hear, quote } = await diwan(t, { shabad: false });
    assert.notEqual(await hear(SUNG, 25, 'ਵਾਹਿਗੁਰੂ'), null, 'the slide is up for the Simran');
    await hear(SPOKEN, 14);
    assert.equal(driver.snapshot().current, null);
    assert.notEqual(await quote(SHABAD), null);
  },
);

test('one pangti said word by word is not a reading', { skip: !userData }, async (t) => {
  const { hear, readOn, say } = await diwan(t);
  await hear(SPOKEN, 20);
  await readOn();
  say(1, 10); // about 5 s
  assert.notEqual(await hear(SPOKEN, 35), null, 'the slide comes back after it');
});

test('the slide taken down just as the pangti under it is said', { skip: !userData }, async (t) => {
  const { driver, hear, say } = await diwan(t);
  assert.notEqual(await hear(SPOKEN, 20), null);
  say(1, 3);
  await hear(SPOKEN, 1.5);
  driver.dismissSlide();
  assert.equal(await hear(SPOKEN, 40), null);
});

test('katha, then an Ardas: the Hukamnama is not a quote', { skip: !userData }, async (t) => {
  const { driver, hear, readOn } = await diwan(t);
  await hear(SPOKEN, 20);
  driver.ardas();
  assert.equal(driver.snapshot().hold, 'ardas');
  await hear(SPOKEN, 70);
  await readOn();
  assert.equal(await hear(SPOKEN, 16), null, 'the slide covered it');
});
