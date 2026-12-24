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
function start({ passMs, light = LIGHT, ramGb = 16, lightFails = false }) {
  const log = [];
  ['./model-choice', './pace', './index', './speech-model', './infer', './model-manager'].forEach(
    (f) => delete require.cache[path(f)],
  );
  os.totalmem = () => ramGb * GB;
  const put = (f, exports) => {
    require.cache[path(f)] = { id: path(f), filename: path(f), loaded: true, exports };
  };
  put('./speech-model', { active: () => FULL, stream: () => light });
  put('./model-manager', { ensureModel: async () => FULL.onnx, isReady: () => true });
  class Infer {
    constructor(model) {
      this.model = model;
      if (model.stream) this.timePiece = async () => 5;
    }

    static async create(file, vocab, model = FULL) {
      if (model.stream && lightFails) throw new Error('no');
      log.push(`load ${model.name}`);
      return new Infer(model);
    }

    // eslint-disable-next-line class-methods-use-this
    async emissions() {
      const until = performance.now() + passMs();
      while (performance.now() < until);
    }

    async release() {
      log.push(`release ${this.model.name}`);
    }
  }
  put('./infer', { Infer, heardForComparing: () => '', resampleTo16k: () => null });
  put('./sentencepiece', { SP: { load: () => ({}) } });
  /* eslint-disable global-require */
  return { engine: require('./index'), choice: require('./model-choice'), log };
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
    const first = start({ passMs: () => 150 });
    assert.equal((await first.engine.ready()).model.name, 'light');
    assert.deepEqual(first.log, ['load full', 'load light', 'release full']);
    assert.equal(first.engine.pace.describe().model, 'light');
    const next = start({ passMs: () => 150 });
    assert.equal(next.choice.current().name, 'light'); // named right before anything is loaded
    await next.engine.ready();
    assert.deepEqual(next.log, ['load light']);
  });

  it('one busy moment does not decide', async () => {
    let n = 0;
    const { engine } = start({
      passMs: () => {
        n += 1;
        return n <= 7 ? 150 : 10;
      },
    });
    assert.equal((await engine.ready()).model.name, 'full');
  });

  it('too little memory: streaming at once, the full model is never loaded', async () => {
    const { engine, log } = start({ passMs: () => 10, ramGb: 5.9 });
    await engine.ready();
    assert.deepEqual(log, ['load light']);
    assert.equal((await engine.recheckModel()).model.name, 'light');
    assert.deepEqual(log, ['load light']);
  });

  it('no streaming pack, or one that does not load: the full model, as before', async () => {
    const none = start({ passMs: () => 150, light: null });
    assert.equal((await none.engine.ready()).model.name, 'full');
    const bad = start({ passMs: () => 150, lightFails: true });
    assert.equal((await bad.engine.ready()).model.name, 'full');
    assert.equal(bad.choice.saved(), null);
    const badLow = start({ passMs: () => 10, lightFails: true, ramGb: 5 });
    assert.equal((await badLow.engine.ready()).model.name, 'full');
  });

  it('the check on this computer goes back to the full model once it keeps up, and the other way', async () => {
    let ms = 150;
    const { engine, choice, log } = start({ passMs: () => ms });
    await engine.ready();
    assert.equal((await engine.recheckModel()).model.name, 'light');
    assert.deepEqual(log.slice(3), ['load full', 'release full']);
    ms = 10;
    assert.equal((await engine.recheckModel()).model.name, 'full');
    assert.equal(choice.saved(), null);
    assert.equal((await engine.ready()).model.name, 'full');
    ms = 150;
    assert.equal((await engine.recheckModel()).model.name, 'light');
    assert.equal(choice.saved().why, 'slow');
  });

  it('a remembered answer is only for this computer and these models', async () => {
    const { choice } = start({ passMs: () => 10 });
    choice.remember('slow');
    assert.equal(choice.known({ ramGb: 16 }), 'slow');
    assert.equal(choice.known({ ramGb: 16, pick: 'full' }), null);
    const other = start({ passMs: () => 10, light: { ...LIGHT, name: 'light-2' } });
    assert.equal(other.choice.known({ ramGb: 16 }), null);
  });
});

describe('the choice in the Autopilot settings', () => {
  it('Streaming on a fast computer, Regular on a slow one: the choice wins, also at the next start', async () => {
    const fast = start({ passMs: () => 10 });
    fast.choice.setPick('stream');
    await fast.engine.ready();
    assert.deepEqual(fast.log, ['load light']);
    fast.choice.setPick('full');
    const slow = start({ passMs: () => 150, ramGb: 5 });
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
    assert.deepEqual(log, ['load full', 'load light', 'load full']);
    assert.equal(await engine.applyPick(), false); // every later stop: nothing to do
  });

  it('while listening nothing changes; once it stops, it does', async () => {
    const { engine, choice } = start({ passMs: () => 10 });
    await engine.ready();
    choice.setPick('stream');
    assert.equal(await engine.applyPick({ idle: () => false }), false);
    assert.equal((await engine.ready()).model.name, 'full');
    assert.equal(await engine.applyPick(), true);
    assert.equal((await engine.ready()).model.name, 'light');
  });

  it('automatic again on a slow computer streams; a model that does not load changes nothing', async () => {
    const { engine, choice } = start({ passMs: () => 150 });
    choice.setPick('full');
    await engine.ready();
    choice.setPick('auto');
    assert.equal(await engine.applyPick(), true);
    assert.equal((await engine.ready()).model.name, 'light');
    const bad = start({ passMs: () => 10, lightFails: true });
    await bad.engine.ready();
    bad.choice.setPick('stream');
    assert.equal(await bad.engine.applyPick(), false);
    assert.equal((await bad.engine.ready()).model.name, 'full');
  });
});

describe('falling behind while listening', () => {
  const listen = (pace, minutes, behindShare) => {
    for (let s = 0; s < minutes * 60; s += 1) {
      pace.observe(s % 10 < behindShare * 10 ? 0.9 : 0, 1e9 + s * 1000);
    }
  };
  it('behind a third of the time: the next start streams; the running model stays', async () => {
    const { engine, choice } = start({ passMs: () => 10 });
    await engine.ready();
    listen(engine.pace, 6, 0.3);
    assert.equal(choice.saved().why, 'behind');
    assert.equal((await engine.ready()).model.name, 'full');
    const next = start({ passMs: () => 10 });
    assert.equal((await next.engine.ready()).model.name, 'light');
  });
  it('brief catch-ups, or only a few minutes: nothing changes', async () => {
    const a = start({ passMs: () => 10 });
    await a.engine.ready();
    listen(a.engine.pace, 30, 0.1);
    assert.equal(a.choice.saved(), null);
    const b = start({ passMs: () => 10 });
    await b.engine.ready();
    listen(b.engine.pace, 4, 1);
    assert.equal(b.choice.saved(), null);
  });
});
