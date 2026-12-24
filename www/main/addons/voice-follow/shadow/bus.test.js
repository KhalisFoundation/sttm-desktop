// The shadow bus records the sevadaar's own screen changes, told apart from Voice Autopilot's by
// their source (source.js), and each engine's timeline.
// Run with: node --test www/main/addons/voice-follow/shadow/bus.test.js
const { describe, it, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const bus = require('./bus');
const source = require('./source');

const rowsOf = (dir, file) => {
  const f = path.join(dir, file);
  if (!fs.existsSync(f)) return [];
  return fs
    .readFileSync(f, 'utf8')
    .trim()
    .split('\n')
    .map((l) => JSON.parse(l));
};

// A Redux-like store: listeners run inside each dispatch, as easy-peasy's do.
const fakeStore = () => {
  let state = {
    navigator: { activeShabadId: null, activeVerseId: null, isMiscSlide: false, miscSlideText: '' },
  };
  const listeners = new Set();
  return {
    getState: () => state,
    subscribe: (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    set: (patch) => {
      state = { navigator: { ...state.navigator, ...patch } };
      listeners.forEach((l) => l());
    },
  };
};
const labelOf = (nav) => ({
  shabadId: nav.activeShabadId,
  verseId: nav.activeVerseId,
  slide: nav.isMiscSlide ? nav.miscSlideText || true : null,
});
const settle = () =>
  new Promise((r) => {
    setImmediate(r);
  });

describe('shadow bus: who changed the screen', () => {
  let dir;
  let store;
  let unwatch;
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vf-bus-'));
    bus.begin(dir, Date.now());
    store = fakeStore();
    unwatch = source.watchScreen(store, labelOf, (label, origin) => {
      if (origin === 'sevadaar') bus.human(label);
    });
    source.markSevadaar();
  });
  afterEach(() => {
    unwatch();
    bus.setDriver(null);
    bus.end();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('an engine opening a Shabad, in several dispatches, is never the sevadaar', async () => {
    bus.setDriver('zipformer');
    source.asEngine('zipformer', () => {
      store.set({ isMiscSlide: false });
      store.set({ activeShabadId: 2 });
      store.set({ activeVerseId: 20 });
    });
    await settle();
    assert.deepEqual(rowsOf(dir, 'human.jsonl'), []);
  });

  it('the pane showing the line of a Shabad the engine opened follows from the engine', async () => {
    source.asEngine('v6', () => store.set({ activeShabadId: 3 }));
    await settle();
    store.set({ activeVerseId: 31 }); // the Shabad pane, after the Shabad loaded
    await settle();
    assert.deepEqual(rowsOf(dir, 'human.jsonl'), []);
  });

  it('a click is the sevadaar’s, with the engine that was driving, written once it settles', async () => {
    bus.setDriver('v6');
    source.asEngine('v6', () => store.set({ activeShabadId: 3, activeVerseId: 30 }));
    await settle();
    source.markSevadaar(); // a click in the window
    store.set({ activeShabadId: 5 });
    store.set({ activeVerseId: 50 });
    await settle();
    const rows = rowsOf(dir, 'human.jsonl');
    assert.equal(rows.length, 1);
    assert.equal(rows[0].shabadId, 5);
    assert.equal(rows[0].verseId, 50);
    assert.equal(rows[0].driver, 'v6');
  });

  it('with no engine driving, the sevadaar’s rows carry no driver', async () => {
    store.set({ activeShabadId: 7, activeVerseId: 70 });
    await settle();
    assert.equal(rowsOf(dir, 'human.jsonl')[0].driver, null);
  });

  it('each engine has its own timeline', () => {
    bus.zipformer({ shabadId: 1, verseId: 10 });
    bus.v6({ shabadId: 1, verseId: 11 });
    bus.v6({ slide: true });
    assert.deepEqual(
      rowsOf(dir, 'zipformer.jsonl').map((r) => r.verseId),
      [10],
    );
    assert.deepEqual(
      rowsOf(dir, 'v6.jsonl').map((r) => [r.verseId, r.slide]),
      [
        [11, undefined],
        [undefined, true],
      ],
    );
    assert.equal(bus.lastOf('v6').slide, true);
    assert.equal(bus.lastOf('v6').verseId, 11);
  });
});

describe('shadow bus: who drives the screen', () => {
  const events = (dir) => rowsOf(dir, 'events.jsonl');
  afterEach(() => {
    bus.end();
    bus.setDriver(null);
  });

  it('a session begun while an engine drives records it from its first second', () => {
    bus.end();
    bus.setDriver('zipformer'); // Start: no session yet (it begins a moment later)
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vf-bus-'));
    bus.begin(dir, Date.now());
    assert.ok(
      events(dir).some((e) => e.type === 'driver' && e.driver === 'zipformer' && e.t === 0),
    );
    bus.end();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('every change of driver is an event', () => {
    bus.end();
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vf-bus-'));
    bus.begin(dir, Date.now());
    bus.setDriver('v6');
    bus.setDriver('v6');
    bus.setDriver(null);
    assert.deepEqual(
      events(dir)
        .filter((e) => e.type === 'driver')
        .map((e) => e.driver),
      [null, 'v6', null],
    );
    bus.end();
    fs.rmSync(dir, { recursive: true, force: true });
  });
});

describe('shadow bus: usage log with recording off', () => {
  const activity = (dir) =>
    fs
      .readFileSync(path.join(dir, 'activity.jsonl'), 'utf8')
      .trim()
      .split('\n')
      .map((l) => JSON.parse(l));
  const run = (opts) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vf-bus-'));
    bus.begin(dir, Date.now() - 2500, opts); // 2 finished seconds by end()
    bus.level(0.05);
    bus.heard('abcdefgh ijk');
    bus.end();
    const rows = activity(dir);
    fs.rmSync(dir, { recursive: true, force: true });
    return rows;
  };

  it('keeps the counts but never writes the heard words', () => {
    const rows = run({ audio: false });
    assert.ok(rows.length >= 1);
    assert.ok(rows.some((r) => r.letters > 0 && r.level > 0));
    rows.forEach((r) => assert.equal('text' in r, false));
  });

  it('a recording session still writes them', () => {
    const rows = run();
    assert.ok(rows.some((r) => r.text === 'abcdefgh ijk'));
  });

  it('says whether the running session records audio', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vf-bus-'));
    bus.begin(dir, Date.now(), { audio: false });
    assert.equal(bus.audioOn(), false);
    bus.begin(dir, Date.now());
    assert.equal(bus.audioOn(), true);
    bus.end();
    fs.rmSync(dir, { recursive: true, force: true });
  });
});
