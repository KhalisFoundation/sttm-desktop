// The speech model is changed while Autopilot listens (engine/live-model.js). Stand-in models, with the
// app's own streaming code around the streaming one: no Gurbani text, no real sound.
const { describe, it } = require('node:test');
const assert = require('node:assert');

const { LiveModel } = require('../../www/main/addons/voice-follow/engine/live-model');
const { StreamHearing } = require('../../www/main/addons/voice-follow/engine/stream');
const { SharedSound } = require('../../www/main/addons/voice-follow/engine/shared-sound');

const CHUNK = 2048;
const chunkAt = (k) =>
  Float32Array.from({ length: CHUNK }, (_, i) => Math.sin((k * CHUNK + i) ** 1.3 / 500) / 3);

const base = (name) => ({
  model: { name },
  released: 0,
  hear() {},
  newAudio() {},
  async release() {
    this.released += 1;
  },
});
const full = () => ({
  ...base('full'),
  asked: 0,
  async emissions(buf) {
    this.asked += 1;
    await new Promise((ok) => {
      setTimeout(ok, 5);
    });
    assert.equal(this.released, 0, 'a model was released while it answered');
    return { from: 'full', data: new Float32Array(2), frames: Math.floor(buf.length / 640), C: 2 };
  },
});
// Its output rows say which feature frame they came from: the loudness of that very 40 ms.
const light = () => {
  const hearing = new StreamHearing({
    chunkFrames: 64,
    inputFrames: 77,
    holdRows: 3,
    run: async (x) => ({
      rows: Float32Array.from({ length: 16 * 2 }, (_, i) => x[Math.floor(i / 2) * 4 * 80 + 5]),
      classes: 2,
      state: [],
    }),
  });
  return {
    ...base('light'),
    hearing,
    stream: { chunkFrames: 64 },
    hear: (pcm, s) => hearing.hear(pcm, s),
    newAudio: () => hearing.reset(),
    emissions: (buf) => hearing.window(buf),
  };
};

describe('the speech model changed while listening', () => {
  [3, 9, 40, 301].forEach((before) => {
    it(`Light after ${before} chunks answers as if it had listened all along`, async () => {
      const always = new SharedSound(new LiveModel(light()));
      const live = new LiveModel(full());
      const sound = new SharedSound(live);
      for (let k = 0; k < before; k += 1) {
        const c = chunkAt(k);
        always.push(c, 16000);
        sound.push(c, 16000);
      }
      assert.equal(await live.change(light()), true);
      for (let k = before; k < before + 12; k += 1) {
        const c = chunkAt(k);
        always.push(c, 16000);
        sound.push(c, 16000);
      }
      const [want, got] = await Promise.all([always.pass(1e6), sound.pass(1e6)]);
      assert.equal(got.frame0, want.frame0);
      assert.equal(got.frames, want.frames);
      // Where the 0.64 s pieces start differs, so only the pieces' own rows can be compared: each row
      // is one 40 ms frame of sound, and has to be the same one.
      const n = want.frames * want.C;
      let same = 0;
      for (let i = 0; i < n; i += 1) if (Math.abs(got.data[i] - want.data[i]) < 1e-4) same += 1;
      assert.ok(same / n > 0.95, `${same} of ${n} values are of the same moment`);
    });
  });

  it('a window asked of Full, waiting while Light takes over, is answered for its own moment', async () => {
    // 1000 samples a chunk: a beat (every 8192) ends inside one, so the window does too.
    const at = (k) => Float32Array.from({ length: 1000 }, (_, i) => Math.sin((k * 1000 + i) / 900));
    const live = new LiveModel(full());
    const sound = new SharedSound(live);
    for (let k = 0; k < 97; k += 1) sound.push(at(k), 16000);
    const next = light();
    let end = null;
    const { emissions } = next;
    next.emissions = (buf) => {
      end = next.hearing.endOf(buf);
      return emissions(buf);
    };
    let asked;
    await live.change(next, async () => {
      asked = sound.pass(); // Full is still the model: the window ends on the beat
      sound.push(at(97), 16000); // and more sound comes in
    });
    const got = await asked;
    const from = next.hearing.total - live.kept; // both count from the first kept row here
    assert.equal(end - from, 11 * 8192);
    assert.ok((got.frame0 + got.frames) * 640 <= 11 * 8192);
  });

  it('a window asked for during the change waits and is answered by the new model', async () => {
    const old = full();
    const next = { ...full(), model: { name: 'next' } };
    const live = new LiveModel(old);
    const running = live.emissions(new Float32Array(6400));
    let go;
    const change = live.change(
      next,
      () =>
        new Promise((ok) => {
          go = ok;
        }),
    );
    const waiting = live.emissions(new Float32Array(6400));
    await running;
    await new Promise((ok) => {
      setTimeout(ok, 20);
    });
    assert.deepEqual([old.asked, next.asked], [1, 0]);
    go(true);
    assert.equal(await change, true);
    await waiting;
    assert.deepEqual([old.asked, next.asked], [1, 1]);
    assert.deepEqual([old.released, next.released], [1, 0]);
  });

  it('a new model that is refused, or fails its check: the old one goes on', async () => {
    const old = full();
    const live = new LiveModel(old);
    const refused = full();
    assert.equal(await live.change(refused, async () => false), false);
    assert.equal(refused.released, 1);
    await assert.rejects(
      live.change(full(), async () => {
        throw new Error('no');
      }),
    );
    assert.equal(live.infer, old);
    await live.emissions(new Float32Array(6400));
    assert.equal(old.asked, 1);
  });

  it('the microphone opened again: sound from before is not handed on', async () => {
    const live = new LiveModel(full());
    live.hear({}, chunkAt(0));
    live.newAudio();
    const next = light();
    let heard = 0;
    next.hear = () => {
      heard += 1;
    };
    await live.change(next);
    assert.equal(heard, 0);
  });
});
