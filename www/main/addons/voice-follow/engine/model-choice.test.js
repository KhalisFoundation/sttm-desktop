// node --test www/main/addons/voice-follow/engine/model-choice.test.js
// Which speech model a computer runs, with stand-in models that only take time.
const { describe, it, beforeEach, after } = require('node:test');
const assert = require('node:assert');
const os = require('os');

delete process.env.VF_SPEECH_MODEL;
delete process.env.VF_SPEECH_PICK;
delete process.env.VF_TIER;
const path = (f) => require.resolve(f);
const GB = 1024 ** 3;
const realMem = os.totalmem;
const store = new Map();
global.localStorage = {
  getItem: (k) => (store.has(k) ? store.get(k) : null),
  setItem: (k, v) => store.set(k, String(v)),
  removeItem: (k) => store.delete(k),
};

const FULL = { name: 'full', dir: 'x', onnx: 'full.onnx', blank: 0, vocab: ['a'], stream: null };
const LIGHT = { ...FULL, name: 'light', onnx: 'light.onnx', stream: { chunkFrames: 64 } };

// A fresh app start: new modules, stand-in models. passMs() = time of one 4 s window now.
function start({
  passMs,
  light = LIGHT,
  ramGb = 16,
  lightFails = false,
  lightDeaf = false,
  fetchFails = false,
  isReady = true,
  classifier = null,
}) {
  const log = [];
  const fetched = []; // what was loaded when the other models were asked for
  [
    './model-choice',
    './pace',
    './live-model',
    './index',
    './speech-model',
    './infer',
    './model-manager',
    './hwcheck',
  ].forEach((f) => delete require.cache[path(f)]);
  os.totalmem = () => ramGb * GB;
  const put = (f, exports) => {
    require.cache[path(f)] = { id: path(f), filename: path(f), loaded: true, exports };
  };
  put('./speech-model', { active: () => FULL, stream: () => light });
  put('./model-manager', {
    ensureModel: async (m) => m.onnx,
    isReady: () => isReady,
    removeIfDamaged: async () => {},
    fetchAll: async () => {
      fetched.push(log.join(', '));
      if (fetchFails) throw new Error('no internet');
    },
  });
  put('./speech-music', {
    fetchFile: async () => {
      if (fetchFails) throw new Error('no internet');
      await classifier;
    },
  });
  class Infer {
    constructor(model) {
      this.model = model;
      if (!model.stream) return;
      this.stream = { passesPerS: 5.6 };
      this.timePiece = () =>
        new Promise((ok) => {
          setTimeout(ok, 5, 5);
        });
    }

    static async create(file, vocab, model = FULL) {
      if (model.stream && lightFails) throw new Error('no');
      log.push(`load ${model.name}`);
      return new Infer(model);
    }

    // eslint-disable-next-line class-methods-use-this
    async emissions() {
      const ms = passMs();
      const until = performance.now() + ms;
      while (performance.now() < until);
      require('./pace').notePass(ms, 64000); // eslint-disable-line global-require
    }

    async release() {
      log.push(`release ${this.model.name}`);
    }

    /* eslint-disable class-methods-use-this */
    hear() {
      if (this.model.stream && lightDeaf) throw new Error('too long');
    }

    newAudio() {}
    /* eslint-enable class-methods-use-this */
  }
  put('./infer', { Infer, heardForComparing: () => '', resampleTo16k: () => null });
  put('./sentencepiece', { SP: { load: () => ({}) } });
  /* eslint-disable global-require */
  return { engine: require('./index'), choice: require('./model-choice'), log, fetched };
  /* eslint-enable global-require */
}

beforeEach(() => store.clear());
after(() => {
  os.totalmem = realMem;
});

describe('which speech model runs', () => {
  it('a computer that keeps up runs the full model, and the streaming one is never loaded', async () => {
    const { engine, choice, log } = start({ passMs: () => 10 });
    assert.equal((await engine.ready()).model.name, 'full');
    assert.deepEqual(log, ['load full']);
    assert.equal(choice.saved(), null);
    assert.equal(engine.pace.describe().model, 'full');
  });

  it('a slow computer changes to streaming, frees the full model, and starts there next time', async () => {
    const first = start({ passMs: () => 340 });
    assert.equal((await first.engine.ready()).model.name, 'light');
    assert.deepEqual(first.log, ['load full', 'load light', 'release full']);
    assert.equal(first.engine.pace.describe().model, 'light');
    const second = start({ passMs: () => 340 });
    await second.engine.ready();
    assert.deepEqual(second.log, ['load full', 'load light', 'release full']); // one start is not enough
    const next = start({ passMs: () => 340 });
    assert.equal(next.choice.current().name, 'light'); // named right before anything is loaded
    await next.engine.ready();
    assert.deepEqual(next.log, ['load light']);
  });

  it('one slow start of a good computer: the next start is back on the full model, with nothing kept', async () => {
    const bad = start({ passMs: () => 340 });
    assert.equal((await bad.engine.ready()).model.name, 'light');
    const good = start({ passMs: () => 10 });
    assert.equal((await good.engine.ready()).model.name, 'full');
    assert.equal(good.choice.saved(), null);
  });

  it('a little too slow: the full model stays until a second start agrees', async () => {
    const first = start({ passMs: () => 258 });
    assert.equal((await first.engine.ready()).model.name, 'full');
    assert.deepEqual(first.log, ['load full']);
    const second = start({ passMs: () => 258 });
    assert.equal((await second.engine.ready()).model.name, 'light');
    store.clear();
    await start({ passMs: () => 258 }).engine.ready(); // a good computer, busy at one start
    const good = start({ passMs: () => 10 });
    assert.equal((await good.engine.ready()).model.name, 'full');
    assert.equal(good.choice.saved(), null);
  });

  it('after a day the full model is timed again', async () => {
    const { choice } = start({ passMs: () => 10 });
    choice.remember('slow', { starts: 2 });
    assert.equal(choice.known(), 'slow');
    const at = new Date(Date.now() - 25 * 3600 * 1000).toISOString();
    choice.remember('slow', { at, starts: 2 });
    assert.equal(choice.known(), null);
    const { engine } = start({ passMs: () => 10 });
    assert.equal((await engine.ready()).model.name, 'full');
  });

  it('a computer that is only a little slow keeps the full model', async () => {
    const { engine } = start({ passMs: () => 235 });
    assert.equal((await engine.ready()).model.name, 'full');
  });

  it('one busy moment does not decide', async () => {
    let n = 0;
    const { engine } = start({
      passMs: () => {
        n += 1;
        return n <= 12 ? 340 : 10; // two bad timings, then a good one
      },
    });
    assert.equal((await engine.ready()).model.name, 'full');
  });

  it('little memory alone does not decide: a 4 GB computer that keeps up runs the full model', async () => {
    const { engine, log } = start({ passMs: () => 10, ramGb: 3.9 });
    assert.equal((await engine.ready()).model.name, 'full');
    assert.deepEqual(log, ['load full']);
  });

  it('no streaming pack, or one that does not load: the full model, as before', async () => {
    const none = start({ passMs: () => 340, light: null });
    assert.equal((await none.engine.ready()).model.name, 'full');
    const bad = start({ passMs: () => 340, lightFails: true });
    assert.equal((await bad.engine.ready()).model.name, 'full');
    assert.equal(bad.choice.saved(), null);
    const kept = start({ passMs: () => 10, lightFails: true });
    kept.choice.remember('slow', { starts: 2 });
    assert.equal(kept.choice.known(), 'slow');
    assert.equal((await kept.engine.ready()).model.name, 'full');
  });

  it('the check on this computer goes back to the full model once it keeps up, and the other way', async () => {
    let ms = 340;
    const { engine, choice, log } = start({ passMs: () => ms });
    await engine.ready();
    assert.equal((await engine.recheckModel()).model.name, 'light');
    assert.deepEqual(log.slice(3), ['load full', 'release full']);
    ms = 10;
    assert.equal((await engine.recheckModel()).model.name, 'full');
    assert.equal(choice.saved(), null);
    assert.equal((await engine.ready()).model.name, 'full');
    ms = 340;
    assert.equal((await engine.recheckModel()).model.name, 'light');
    assert.equal(choice.saved().why, 'slow');
  });

  it('the other model cannot take over after the check: the one in use stays, and the next start works', async () => {
    let ms = 10;
    const { engine, choice } = start({ passMs: () => ms, lightDeaf: true });
    const live = await engine.ready();
    live.hear(new Float32Array(1600), new Float32Array(1600)); // sound that Light would be given first
    ms = 340;
    await engine.recheckModel();
    assert.equal((await engine.ready()).model.name, 'full');
    assert.equal(choice.current().name, 'full');
  });

  it('a remembered answer is only for this computer and these models', async () => {
    const { choice } = start({ passMs: () => 10 });
    choice.remember('slow', { starts: 2 });
    assert.equal(choice.known(), 'slow');
    assert.equal(choice.known({ pick: 'full' }), null);
    const other = start({ passMs: () => 10, light: { ...LIGHT, name: 'light-2' } });
    assert.equal(other.choice.known(), null);
  });
});

describe('the other model', () => {
  const settle = () =>
    new Promise((ok) => {
      setImmediate(ok);
    });
  it('is downloaded too, once, after the one that runs is loaded, whichever that is', async () => {
    const full = start({ passMs: () => 10 });
    await settle();
    assert.deepEqual(full.fetched, []); // not by opening the app
    await full.engine.ready();
    await full.engine.ready();
    await settle();
    assert.deepEqual(full.fetched, ['load full']);
    const light = start({ passMs: () => 10 });
    light.choice.setPick('stream');
    await light.engine.ready();
    await settle();
    assert.deepEqual(light.fetched, ['load light']);
  });

  it('is downloaded in every Performance mode: Automatic, Full and Light', async () => {
    const modes = [
      ['auto', 'load full'],
      ['full', 'load full'],
      ['stream', 'load light'],
    ];
    for (let i = 0; i < modes.length; i += 1) {
      const [mode, loaded] = modes[i];
      const { engine, choice, fetched } = start({ passMs: () => 10 });
      choice.setPick(mode);
      /* eslint-disable no-await-in-loop */
      await engine.ready();
      await settle();
      /* eslint-enable no-await-in-loop */
      assert.deepEqual(fetched, [loaded], mode);
    }
  });

  it('that cannot be downloaded now changes nothing for the one that runs', async () => {
    const { engine, fetched } = start({ passMs: () => 10, fetchFails: true });
    assert.equal((await engine.ready()).model.name, 'full');
    await settle();
    assert.equal(fetched.length, 1);
    assert.equal((await engine.ready()).model.name, 'full');
  });
});

describe('the sound classifier', () => {
  const settle = () =>
    new Promise((ok) => {
      setTimeout(ok, 100);
    });
  // Is Autopilot ready while the classifier is still on its way, and once it is here?
  const startWith = async (isReady) => {
    let arrive;
    const classifier = new Promise((ok) => {
      arrive = ok;
    });
    const { engine, log } = start({ passMs: () => 1, isReady, classifier });
    let up = false;
    const ready = engine.ready().then(() => {
      up = true;
    });
    await settle();
    assert.deepEqual(log, ['load full']);
    const before = up;
    arrive();
    await ready;
    return before;
  };
  it('the first Start waits for it', async () => {
    assert.equal(await startWith(false), false);
  });
  it('a computer that has its speech model never waits for it', async () => {
    assert.equal(await startWith(true), true);
  });
  it('that cannot be downloaded does not keep Autopilot from starting', async () => {
    const { engine } = start({ passMs: () => 1, isReady: false, fetchFails: true });
    assert.equal((await engine.ready()).model.name, 'full');
  });
});

describe('the choice in the Autopilot settings', () => {
  it('Streaming on a fast computer, Regular on a slow one: the choice wins, also at the next start', async () => {
    const fast = start({ passMs: () => 10 });
    fast.choice.setPick('stream');
    await fast.engine.ready();
    assert.deepEqual(fast.log, ['load light']);
    fast.choice.setPick('full');
    const slow = start({ passMs: () => 340 });
    await slow.engine.ready();
    assert.deepEqual(slow.log, ['load full']);
    assert.equal((await slow.engine.recheckModel()).model.name, 'full');
    assert.equal(slow.engine.pace.describe().modelPick, 'full');
  });

  it('changed while idle: the other model is loaded once, and back to automatic', async () => {
    const { engine, choice, log } = start({ passMs: () => 10 });
    choice.setPick('stream');
    assert.equal(await engine.applyPick(), false); // nothing loaded yet
    assert.deepEqual(log, []);
    choice.setPick('auto');
    await engine.ready();
    choice.setPick('stream');
    const both = await Promise.all([engine.applyPick(), engine.applyPick()]);
    assert.deepEqual(both, [true, false]);
    assert.equal((await engine.ready()).model.name, 'light');
    assert.equal(choice.loaded().name, 'light');
    choice.setPick('auto');
    assert.equal(await engine.applyPick(), true);
    assert.equal((await engine.ready()).model.name, 'full');
    assert.deepEqual(log, [
      'load full',
      'load light',
      'release full',
      'load full',
      'release light',
    ]);
    assert.equal(await engine.applyPick(), false); // every later stop: nothing to do
  });

  const listening = () => true;
  it('changed while listening: at once, both ways, and whoever listens keeps the same object', async () => {
    const { engine, choice, log } = start({ passMs: () => 10 });
    const held = await engine.ready(); // what the recognizer and the followers hold
    choice.setPick('stream');
    assert.equal(await engine.applyPick({ listening }), true);
    assert.equal(held.model.name, 'light');
    assert.equal(await engine.ready(), held);
    assert.equal(engine.pace.describe().model, 'light');
    choice.setPick('full');
    assert.equal(await engine.applyPick({ listening }), true);
    assert.equal(held.model.name, 'full');
    assert.deepEqual(log.slice(1), ['load light', 'release full', 'load full', 'release light']);
  });

  it('two quick clicks while listening: the last one counts', async () => {
    const { engine, choice } = start({ passMs: () => 10 });
    await engine.ready();
    choice.setPick('stream');
    const first = engine.applyPick({ listening });
    choice.setPick('full');
    await Promise.all([first, engine.applyPick({ listening })]);
    assert.equal((await engine.ready()).model.name, 'full');
  });

  it('Automatic while listening: Full on a computer that keeps up, else Light stays until it stops', async () => {
    let passes = 0;
    const fast = start({
      passMs: () => {
        passes += 1;
        return 10;
      },
    });
    fast.choice.setPick('stream');
    await fast.engine.ready();
    fast.choice.setPick('auto');
    passes = 0;
    assert.equal(await fast.engine.applyPick({ listening }), true);
    assert.equal(passes, 7, 'timed more than once: the slide waits for it');
    assert.ok(fast.engine.pace.describe().selfTestMs >= 10);
    assert.equal((await fast.engine.ready()).model.name, 'full');
    store.clear();
    const slow = start({ passMs: () => 340 });
    slow.choice.setPick('stream');
    await slow.engine.ready();
    slow.choice.setPick('auto');
    for (let k = 0; k < 8; k += 1) slow.engine.pace.notePass(20, 64000); // Light, listening
    assert.equal(await slow.engine.applyPick({ listening }), false);
    assert.equal(slow.engine.pace.describe().passMs, 20); // Full's timings are not Light's
    assert.deepEqual(slow.log, ['load light', 'load full', 'release full']);
    assert.equal(slow.choice.saved(), null); // one timing while listening is not kept
    assert.equal(await slow.engine.applyPick(), false); // stopped: timed with care, Light again
    assert.equal(slow.choice.saved().why, 'slow');
  });

  it('changed during the check on this computer: it waits until the check is done', async () => {
    const { engine, choice } = start({ passMs: () => 10 });
    choice.setPick('stream');
    const held = await engine.ready();
    let change;
    // eslint-disable-next-line global-require
    const result = await require('./hwcheck').run(engine, {
      onStep: (step) => {
        if (step !== 'timing') return;
        setTimeout(() => {
          choice.setPick('full');
          change = engine.applyPick();
        });
      },
    });
    assert.equal(result.error, undefined);
    assert.equal(result.model, 'light');
    assert.equal(await change, true);
    assert.equal(held.model.name, 'full');
  });

  it('Automatic while listening with Full: nothing is timed until it stops', async () => {
    const { engine, choice, log } = start({ passMs: () => 340 });
    choice.setPick('full');
    await engine.ready();
    choice.setPick('auto');
    assert.equal(await engine.applyPick({ listening }), false);
    assert.deepEqual(log, ['load full']);
    assert.equal(await engine.applyPick(), true);
    assert.equal((await engine.ready()).model.name, 'light');
  });

  it('automatic again on a slow computer streams; a model that does not load changes nothing', async () => {
    const { engine, choice } = start({ passMs: () => 340 });
    choice.setPick('full');
    await engine.ready();
    choice.setPick('auto');
    assert.equal(await engine.applyPick(), true);
    assert.equal((await engine.ready()).model.name, 'light');
    store.clear();
    const saved = start({ passMs: () => 10, lightFails: true }); // Light chosen before this start
    saved.choice.setPick('stream');
    assert.equal((await saved.engine.ready()).model.name, 'full');
    assert.equal(saved.choice.pickFailed(), true);
    store.clear();
    const bad = start({ passMs: () => 10, lightFails: true });
    await bad.engine.ready();
    bad.choice.setPick('stream');
    assert.equal(await bad.engine.applyPick({ listening }), false);
    assert.equal(bad.choice.pickFailed(), true);
    bad.choice.setPick('stream'); // the same again: still says so
    assert.equal(bad.choice.pickFailed(), true);
    bad.choice.setPick('full');
    assert.equal(bad.choice.pickFailed(), false);
    bad.choice.setPick('stream');
    assert.equal((await bad.engine.ready()).model.name, 'full');
  });
});

describe('falling behind while listening', () => {
  // secs seconds of listening; late(s) = is the computer late in second s. Late: 0.7 s of audio waits (the
  // audio loop never lets much more than 1 s wait) and a 4 s window takes passMs.
  let clock = 1e9;
  const listen = (pace, secs, late, passMs = 400) => {
    for (let s = 0; s < secs; s += 1) {
      clock += 1000;
      const now = late(s);
      for (let k = 0; k < 8; k += 1) pace.notePass(now ? passMs : 100, 64000);
      pace.observe(now ? 0.7 : 0, clock);
    }
  };
  const always = () => true;
  const app = async () => {
    const a = start({ passMs: () => 10 });
    await a.engine.ready();
    return a;
  };
  const age = (days) => {
    const s = JSON.parse(store.get('vfSpeechChoice'));
    s.at = new Date(Date.now() - days * 24 * 3600 * 1000).toISOString();
    store.set('vfSpeechChoice', JSON.stringify(s));
  };
  it('late for over ten minutes on end: the next start streams; the running model stays', async () => {
    const { engine, choice } = await app();
    listen(engine.pace, 620, always);
    assert.equal(choice.saved().why, 'behind');
    assert.equal((await engine.ready()).model.name, 'full');
    assert.equal((await (await app()).engine.ready()).model.name, 'light');
  });
  it('a short breath is no recovery', async () => {
    const { engine, choice } = await app();
    listen(engine.pace, 700, (s) => s % 60 >= 5);
    assert.equal(choice.saved().why, 'behind');
  });
  it('late again and again but recovering every time: nothing changes', async () => {
    const { engine, choice } = await app();
    listen(engine.pace, 3 * 3600, (s) => s % 600 < 540); // nine minutes late, one minute fine
    assert.equal(choice.saved(), null);
  });
  it('a slightly slow computer that always waits a little: nothing changes', async () => {
    const { engine, choice } = await app();
    listen(engine.pace, 3600, always, 310);
    assert.equal(choice.saved(), null);
  });
  it('Full chosen by hand: nothing is kept', async () => {
    const { engine, choice } = await app();
    choice.setPick('full');
    listen(engine.pace, 1200, always);
    assert.equal(choice.saved(), null);
  });
  it('back to the full model after a day; behind a second time, after a week', async () => {
    listen((await app()).engine.pace, 620, always);
    age(1.1);
    const back = await app();
    assert.equal((await back.engine.ready()).model.name, 'full');
    listen(back.engine.pace, 620, always);
    age(1.1);
    assert.equal((await (await app()).engine.ready()).model.name, 'light');
    age(7.1);
    assert.equal((await (await app()).engine.ready()).model.name, 'full');
  });
});
