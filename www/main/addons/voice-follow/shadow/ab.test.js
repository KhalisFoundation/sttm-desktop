// The A/B's models in the main window. Run with: node --test www/main/addons/voice-follow/shadow/ab.test.js
const { describe, it, beforeEach } = require('node:test');
const assert = require('node:assert/strict');

delete process.env.VF_SPEECH_MODEL;
const store = new Map([]);
global.window = {
  localStorage: { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, v) },
};
const { createAb, BEHIND_KEY } = require('./ab');
const { drove } = require('./slots');

// A stand-in app: v1 loaded, sidak in the install, 50 ms per pass, nothing recording.
const app = (over = {}) => {
  const a = {
    pack: 'speech-pack',
    stream: false,
    loaded: true,
    installed: true,
    passMs: 50,
    timed: [],
    broken: false,
    on: false, // recording
    memory: 16e9,
    changes: [],
    second: null,
    listeners: [],
    ...over,
  };
  const changed = () => a.listeners.forEach((f) => f());
  a.ab = createAb({
    engine: {
      isLoaded: () => a.loaded,
      ready: async () => {
        a.loaded = true;
        return { model: { stream: a.stream } };
      },
      fullPack: () => a.pack,
      useFull: async (name, { idle }) => {
        await null;
        if (!idle() || a.broken) return false;
        a.pack = name;
        a.changes.push(name);
        changed();
        return true;
      },
      pace: {
        keepsUp: (ms) => ms <= 250,
        describe: () => ({ selfTestMs: a.passMs }),
        timeModel: async () => a.timed.shift(),
      },
    },
    choice: { onChange: (f) => a.listeners.push(f) },
    speechModel: { bundledPack: () => (a.installed ? '/x' : null) },
    second: {
      open: (b) => {
        a.second = b;
      },
      close: () => {
        a.second = null;
      },
    },
    storage: () => window.localStorage,
    recording: () => a.on,
    memory: () => a.memory,
    wait: async () => {},
  });
  a.changed = changed;
  a.go = async () => {
    a.ab.refresh();
    let w;
    do {
      w = a.ab.settled();
      await w; // eslint-disable-line no-await-in-loop
    } while (w !== a.ab.settled());
  };
  return a;
};

describe('A/B models', () => {
  beforeEach(() => {
    store.delete(BEHIND_KEY);
    drove('zipformer'); // the last time, so it is sidak's turn
  });

  it('the model whose turn it is runs in the panel, the other one in the second window', async () => {
    const a = app();
    await a.go();
    assert.deepEqual([a.ab.main(), a.second, a.ab.second()], ['sidak', 'zipformer', 'zipformer']);
    assert.ok(!a.ab.state().changing && a.ab.state().on);
    assert.deepEqual(a.changes, ['speech-pack-sidak']);
    a.on = true; // Start
    a.ab.started();
    await a.go();
    assert.equal(a.ab.main(), 'sidak');
    a.on = false; // Stop
    await a.go();
    assert.deepEqual([a.ab.main(), a.second], ['zipformer', 'sidak']);
  });

  it('Start pressed before any model is loaded waits for the one whose turn it is', async () => {
    const a = app({ loaded: false });
    await a.go();
    assert.equal(a.ab.state().why, 'starting');
    await a.ab.prepare();
    assert.deepEqual([a.ab.main(), a.second], ['sidak', 'zipformer']);
  });

  it('an install with one model is left alone', async () => {
    const a = app({ installed: false });
    await a.go();
    assert.deepEqual([a.changes, a.second, a.ab.state().why], [[], null, 'one model']);
  });

  it('the streaming model runs alone, and is Zipformer v1', async () => {
    const a = app();
    await a.go();
    a.stream = true; // Light mode chosen
    a.pack = 'speech-pack-stream';
    a.changed();
    await a.go();
    assert.deepEqual([a.ab.main(), a.second, a.ab.second()], ['zipformer', null, null]);
    assert.equal(a.ab.state().why, 'light');
  });

  it('a computer too slow for two runs v1 alone; one slow timing is not enough', async () => {
    const slow = app({ passMs: 200, timed: [190, 180] });
    await slow.go();
    assert.deepEqual(
      [slow.ab.main(), slow.second, slow.ab.state().why],
      ['zipformer', null, 'slow'],
    );
    const once = app({ passMs: 200, timed: [100] });
    await once.go();
    assert.ok(once.ab.state().on);
    const small = app({ memory: 4e9 });
    await small.go();
    assert.equal(small.ab.state().why, 'slow');
  });

  it('after falling behind twice in a day v1 runs alone', async () => {
    const a = app();
    await a.go();
    a.ab.behind();
    await a.go();
    assert.ok(a.ab.state().on);
    a.ab.behind();
    await a.go();
    assert.deepEqual([a.ab.main(), a.second, a.ab.state().why], ['zipformer', null, 'behind']);
  });

  it('nothing changes during a recording', async () => {
    const a = app();
    await a.go();
    a.on = true;
    a.stream = true; // Light mode chosen meanwhile
    a.changed();
    await a.go();
    assert.deepEqual([a.ab.main(), a.second, a.changes.length], ['sidak', 'zipformer', 1]);
  });

  it('a recording begun before the A/B was ready keeps v1 in the panel and gets the other', async () => {
    const a = app({ loaded: false });
    await a.go();
    assert.equal(a.ab.state().why, 'starting');
    a.on = true;
    a.loaded = true;
    await a.go();
    assert.deepEqual([a.changes, a.ab.main(), a.ab.second()], [[], 'zipformer', 'sidak']);
  });

  it('a model that does not load: v1 alone', async () => {
    const a = app({ broken: true });
    await a.go();
    assert.deepEqual([a.ab.main(), a.second, a.ab.state().why], ['zipformer', null, 'failed']);
  });
});
