// A diwan for the component tests: a Shabad on screen, and what is heard from then on. The speech model and
// the speech-or-singing classifier are scripted, so no model is needed: what is tested is what the
// component does with what it hears.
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
const HUKAMNAMA = 2803; // a Shabad that is not part of a Bani
const SPEECH = 'ਸੰਗਤ ਜੀ ਲੰਗਰ ਤਿਆਰ ਹੈ'; // an announcement, not Gurbani: nothing on screen is heard
const SPOKEN = { speech: 0.9, singing: 0, music: 0 };
const SUNG = { speech: 0, singing: 0.9, music: 0.9 };

let corpus; // read once for all the tests
async function diwan(t, { shabad = true, shown = SHABAD, settings = {} } = {}) {
  corpus = corpus || readCorpus(userData);
  const all = await corpus;
  const rows = all.filter((x) => x.shabadId === shown);
  const verses = [...new Set(rows.map((x) => x.verseId))].sort((a, b) => a - b);
  const engine = require('../../www/main/addons/voice-follow/engine');
  const { speechMusic } = engine;
  const sessionLog = require('../../www/main/addons/voice-follow/engine/session-log');
  const { logEvent } = sessionLog;
  const why = []; // why each slide went up
  sessionLog.logEvent = (type, fields) => {
    if (type === 'not_gurbani' && fields.visible) why.push(fields.why);
    return null;
  };
  let sound = SUNG;
  let words = null; // what the speech model hears
  let names = null; // the names in its letter scores: null for a model they cannot be read from
  let saying = null; // said from this pangti on, a word at a time, so many words, each pangti this many
  const scripted = async (lines) => ({
    cur: 0,
    verseIds: lines.map((l) => l.verseId),
    adopt: () => true,
    seek: () => true,
    push: async () => {
      if (!saying || saying.word >= saying.words) return null; // speaking: the follower does not move on
      saying.word += 1;
      const lineIndex = saying.line + Math.floor((saying.word - 1) / saying.each);
      return { lineIndex, wordIndex: saying.word, confidence: 0.95 };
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
      push: async () => words && { text: words, audioSec: 0.5, ...(names && { names }) },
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
  let guru = null; // whose name our slide has (1 to 11), or null: Waheguru
  let now = 0;
  const driver = await createDriver({
    userData,
    replay: true,
    userSettings: settings,
    onEvent: (e) => {
      if (e.type === 'seeking') slides.push({ t: now, up: e.visible });
      if (e.type === 'slide') guru = e.guru;
    },
  });
  t.after(async () => {
    await driver.stop();
    driver.close(); // or every test's search index stays in memory together
    Object.assign(engine, own);
    sessionLog.logEvent = logEvent;
  });
  await driver.start();
  // Hears this for some seconds; how long until the slide went up in that time, or null.
  const hear = async (what, seconds, text = null, bySound = null) => {
    sound = what;
    words = text;
    names = bySound;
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
      shabadId: shown,
      verseId: verses[1],
      verse: rows.find((x) => x.verseId === verses[1]).ascii,
    });
    await hear(SUNG, 25);
  }
  // The switch judge settles on another Shabad, though none of its pangtis was clearly heard.
  const quote = async (shabadId = OTHER, line = 0, opts = undefined) => {
    const found = all.filter((x) => x.shabadId === (shabadId === 'bani:1000' ? OTHER : shabadId));
    const { verseId, ascii } = found[line];
    await driver.lock({ shabadId, verseId, verse: ascii }, opts);
    return driver.snapshot().current;
  };
  const say = (line, count, each = count) => {
    saying = { line, words: count, word: 0, each };
  };
  // Another Shabad's pangtis are found one after the other, until it opens.
  const readOn = async (shabadId = OTHER) => {
    const before = driver.snapshot().current;
    for (let line = 0; line < 5 && driver.snapshot().current === before; line += 1) {
      await quote(shabadId, line);
      if (driver.snapshot().current === before) await hear(SPOKEN, 4);
    }
    assert.equal(driver.snapshot().current, shabadId === OTHER ? 'bani:1000' : shabadId);
  };
  const slideUp = () => slides.length > 0 && slides[slides.length - 1].up;
  const downs = () => slides.filter((e) => !e.up).length;
  const guruUp = () => (slideUp() ? guru : null);
  return { driver, verses, hear, quote, say, readOn, why, slideUp, guruUp, downs };
}

module.exports = { diwan, SHABAD, OTHER, HUKAMNAMA, SPEECH, SPOKEN, SUNG, userData };
