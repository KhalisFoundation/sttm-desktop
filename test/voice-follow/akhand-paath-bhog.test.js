// The Bhog of an Akhand Paath: Mundavani right after Salok Mahalla 9 was followed as a Bani starts
// following in Ang order. The followers are scripted (they report the pangti being read,
// by verse ID), so no speech model is needed: this tests what the component does with them.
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
const BEFORE_SM9 = 5480; // Ang 1425-1426
const SM9_LAST = 5537;
const MUNDAVANI = 5538;
const AFTER_MUNDAVANI = 5539;
const RAAGMALA = 5540;

async function bhog(t) {
  const rows = await readCorpus(userData);
  const versesOf = (sid) =>
    [...new Set(rows.filter((r) => r.shabadId === sid).map((r) => r.verseId))].sort(
      (a, b) => a - b,
    );
  const engine = require('../../www/main/addons/voice-follow/engine');
  const sessionLog = require('../../www/main/addons/voice-follow/engine/session-log');
  const speechMusic = require('../../www/main/addons/voice-follow/engine/speech-music');
  speechMusic.ensure = async () => false; // not needed here, and its threads keep Node open
  const logged = [];
  let reading = null;
  const scripted = async (lines) => {
    const follower = {
      cur: -1,
      verseIds: lines.map((l) => l.verseId),
      adopt: () => true,
      push: async () => {
        const lineIndex = follower.verseIds.indexOf(reading);
        if (lineIndex < 0) return null;
        follower.cur = lineIndex;
        return { lineIndex, verseId: reading, confidence: 0.95 };
      },
    };
    return follower;
  };
  const own = {
    ready: engine.ready,
    isReady: engine.isReady,
    createRecognizer: engine.createRecognizer,
    createFollower: engine.createFollower,
    createPaathFollower: engine.createPaathFollower,
    logEvent: sessionLog.logEvent,
  };
  Object.assign(engine, {
    ready: async () => {},
    isReady: () => true,
    createRecognizer: async () => ({
      push: async () => null,
      createFinder: () => ({ look: async () => null }),
    }),
    createFollower: scripted,
    createPaathFollower: scripted,
  });
  sessionLog.logEvent = (type, fields) => {
    logged.push({ type, ...fields });
    return null;
  };
  const shown = [];
  const driver = await createDriver({
    userData,
    replay: true,
    onEvent: (e) => e.type === 'shabad' && shown.push(e.shabadId),
  });
  t.after(async () => {
    await driver.stop();
    driver.close(); // or every test's search index stays in memory together
    const { logEvent, ...rest } = own;
    Object.assign(engine, rest);
    sessionLog.logEvent = logEvent;
  });
  await driver.start();
  let now = 0;
  const hear = async (verseId, seconds) => {
    reading = verseId;
    for (let i = 0; i < seconds * 4; i += 1) {
      now += 0.25;
      await driver.push(new Float32Array(4000), now);
      await driver.drain();
    }
  };
  const read = async (sid) => {
    for (const verseId of versesOf(sid)) await hear(verseId, 5);
  };
  const lock = (sid, verseId = versesOf(sid)[0]) =>
    driver.lock({ shabadId: sid, verseId, verse: rows.find((r) => r.verseId === verseId).ascii });
  return { driver, logged, shown, versesOf, hear, read, lock };
}

const bhogStarts = (logged) => logged.filter((e) => e.type === 'paath_seq_on' && e.section === 30);

test(
  'Mundavani right after Salok Mahalla 9 as a Bani starts following in Ang order',
  { skip: !userData },
  async (t) => {
    const { logged, versesOf, hear, lock } = await bhog(t);
    await lock('bani:30', versesOf(SM9_LAST)[0]);
    await hear(versesOf(SM9_LAST)[1], 5);
    assert.equal(bhogStarts(logged).length, 0);
    await lock(MUNDAVANI);
    assert.equal(bhogStarts(logged).length, 1);
  },
);

test(
  'Mundavani with no Salok Mahalla 9 before it still opens Rehras',
  { skip: !userData },
  async (t) => {
    const { logged, shown, read, lock } = await bhog(t);
    await lock(MUNDAVANI);
    await read(MUNDAVANI);
    await read(AFTER_MUNDAVANI);
    assert.ok(shown.includes('bani:21'));
    assert.equal(bhogStarts(logged).length, 0);
  },
);

test(
  'Mundavani after Salok Mahalla 9 as a Bani goes on to Raagmala, and Rehras does not open',
  { skip: !userData },
  async (t) => {
    const { driver, shown, versesOf, read, lock } = await bhog(t);
    await lock('bani:30', versesOf(SM9_LAST)[0]);
    await lock(MUNDAVANI);
    await read(MUNDAVANI);
    await read(AFTER_MUNDAVANI);
    await read(RAAGMALA);
    assert.ok(!shown.includes('bani:21'));
    assert.equal(driver.snapshot().current, RAAGMALA);
  },
);

['bani:10', 'bani:22', 'bani:90', BEFORE_SM9, SM9_LAST].forEach((from) => {
  test(`Mundavani after ${from} does not start it`, { skip: !userData }, async (t) => {
    const { logged, versesOf, lock } = await bhog(t);
    await lock(from, typeof from === 'string' ? versesOf(MUNDAVANI)[0] : undefined);
    await lock(MUNDAVANI);
    assert.equal(bhogStarts(logged).length, 0);
  });
});
