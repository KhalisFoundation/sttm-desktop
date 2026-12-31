/* global BigInt, BigInt64Array */
// Kept as it is on experimental-release: the listening code is not rewritten to suit the linter.
/* eslint-disable max-classes-per-file, prefer-destructuring, no-continue, no-restricted-syntax */
// Shared karansea CTC inference core (JS port of the numpy bits).
// onnxruntime-node is a native addon. Load it on first use, not when the app opens: on a PC that
// cannot load it (old CPU, missing Microsoft C++ runtime) only Khalis Autopilot fails, with a message,
// instead of the whole window staying white.
let ortModule = null;
const ort = () => {
  if (!ortModule) ortModule = require('onnxruntime-node'); // eslint-disable-line global-require
  return ortModule;
};
const pace = require('./pace');
// The speech model's vocabulary (id -> piece), blank id and ONNX names: Karanbir's built-in model,
// or the model pack VF_SPEECH_MODEL points at (see speech-model.js).
const MODEL = require('./speech-model').active();

const VOCAB = MODEL.vocab;

const TEST_PASS_MS = process.env.VF_TEST_WAV ? Number(process.env.VF_TEST_PASS_MS || 0) : 0;
const SR = 16000;
const BLANK = MODEL.blank;

// Heard text only (never a pangti), made ready for comparing: see compared.js.
const { heardForComparing } = require('./compared');

function resampleTo16k(pcm, inSr) {
  if (inSr === SR) return pcm;
  const n = Math.round((pcm.length * SR) / inSr);
  if (n <= 0) return new Float32Array(0);
  const out = new Float32Array(n);
  const last = pcm.length - 1;
  for (let k = 0; k < n; k++) {
    const x = (k * pcm.length) / n; // linspace(0,len,n,endpoint=False)
    if (x <= 0) {
      out[k] = pcm[0];
      continue;
    }
    if (x >= last) {
      out[k] = pcm[last];
      continue;
    }
    const i0 = Math.floor(x);
    const frac = x - i0;
    out[k] = pcm[i0] * (1 - frac) + pcm[i0 + 1] * frac;
  }
  return out;
}

const { StreamHearing, sessionRunner, passesPerS } = require('./stream');

class Infer {
  constructor(sess, vocab, frontend = null, model = MODEL) {
    this.sess = sess;
    this.model = model;
    this.vocab = vocab;
    // audio -> features session, for a model pack whose ONNX takes features (null: audio in).
    this.frontend = frontend;
    // Wall ms of each model pass since perfStats() last read them (session health).
    this.perf = { ms: [], since: Date.now(), repeats: 0 };
    // The last window and its output. The recognizer and the follower each keep their own
    // copy of the same audio, so while a Bani or Shabad is followed every other follower
    // window is byte-identical to the recognizer's: the model is run once per distinct
    // window (a third of the passes while following) — in the aligned tiers only, see
    // emissions(). VF_NO_MEMO=1 turns it off (A/B).
    this.memo = process.env.VF_NO_MEMO ? null : { buf: null, out: null };
  }

  static sameWindow(a, b) {
    if (!a || !b || a.length !== b.length) return false;
    for (let i = 0; i < a.length; i += 1) if (a[i] !== b[i]) return false;
    return true;
  }

  // Inference timing since the last call: windows decoded, median/max ms per window,
  // windows per second of wall time. Resets the record.
  perfStats() {
    const { ms, since, repeats } = this.perf;
    const now = Date.now();
    this.perf = { ms: [], since: now, repeats: 0 };
    const sorted = [...ms].sort((a, b) => a - b);
    const span = Math.max(0.001, (now - since) / 1000);
    return {
      windows: ms.length,
      repeats, // windows answered from the memo (no model pass)
      medianMs: sorted.length ? Math.round(sorted[Math.floor(sorted.length / 2)]) : null,
      maxMs: sorted.length ? Math.round(sorted[sorted.length - 1]) : null,
      windowsPerSec: Math.round((ms.length / span) * 100) / 100,
    };
  }

  static async create(modelPath, vocab = VOCAB, model = MODEL) {
    // ONNX Runtime defaults to one spinning thread per core (9.9 cores busy on a 20-core PC
    // for work 4 threads finish in 239 ms of the 500 ms hop). 4 threads give bit-identical
    // output to the default (58/58 kirtan windows, zero confidence difference) and use 2.3
    // of 8 cores. Machines with 4-7 logical cores also get 4 threads (Nov 2026, real hardware,
    // 4 s window): 4 physical cores 126 -> 73 ms per pass (1.7x; an older 4-core i5 then keeps
    // up instead of dropping audio), 2 cores x 2 hyper-threads 133-179 -> 137-175 ms (no loss).
    // The CPU time per pass is about the same (4 x 73 vs 2 x 126 core-ms); it just finishes
    // sooner. 2-3 logical cores keep 2 threads: on 2 virtual cores more threads were slower
    // (311 -> 520 ms).
    // eslint-disable-next-line global-require
    const cores = require('os').cpus().length;
    // VF_ORT_THREADS (benchmarks, A/B of thread counts) overrides the rule.
    const env = parseInt(process.env.VF_ORT_THREADS || '', 10);
    let threads = cores >= 4 ? 4 : Math.max(1, Math.min(2, cores));
    if (env > 0) threads = env;
    const opts = {
      intraOpNumThreads: threads,
      interOpNumThreads: 1,
      extra: { session: { 'session.intra_op.allow_spinning': '0' } },
    };
    const sess = await ort().InferenceSession.create(modelPath, opts);
    // eslint-disable-next-line no-use-before-define
    if (model.stream) return new StreamInfer(sess, vocab, model);
    const frontend = model.frontend
      ? await ort().InferenceSession.create(model.frontend.onnx, opts)
      : null;
    return new Infer(sess, vocab, frontend, model);
  }

  // Gives the model's memory back. Only for a model no engine was handed.
  async release() {
    try {
      await this.sess.release();
      if (this.frontend) await this.frontend.release();
    } catch (_) {
      /* it goes with the process */
    }
  }

  // Audio as it arrives (engines call this on every chunk). Only a streaming model needs it.
  // eslint-disable-next-line class-methods-use-this
  hear() {}

  // A new listening session.
  // eslint-disable-next-line class-methods-use-this
  newAudio() {}

  // buf: Float32Array @16k -> {data:Float32Array flat, frames, C}
  async emissions(buf) {
    // The memo serves the aligned tiers only: in the fast tier (a computer that keeps up)
    // every window is a model pass, exactly as before the tiers existed.
    const memo = this.memo && pace.current().aligned ? this.memo : null;
    if (memo && Infer.sameWindow(memo.buf, buf)) {
      this.perf.repeats += 1;
      return memo.out;
    }
    const t0 = Date.now();
    const out = await this.run(buf);
    // Scripted end-to-end tests only (VF_TEST_WAV is the microphone): VF_TEST_PASS_MS adds this
    // much time per 4 s window, to run a fast computer at a slower one's measured speed.
    if (TEST_PASS_MS > 0) {
      await new Promise((r) => {
        setTimeout(r, (TEST_PASS_MS * buf.length) / (4 * 16000));
      });
    }
    const ms = Date.now() - t0;
    if (this.perf.ms.length < 100000) this.perf.ms.push(ms);
    pace.notePass(ms, buf.length);
    if (this.memo) this.memo = { buf: buf.slice(0), out };
    return out;
  }

  // One model pass, untimed (emissions() times it: a benchmark that slows the model wraps run).
  async run(buf) {
    const { io } = this.model;
    const audio = new (ort().Tensor)('float32', buf, [1, buf.length]);
    const audioLen = new (ort().Tensor)('int64', BigInt64Array.from([BigInt(buf.length)]), [1]);
    let feeds;
    if (this.frontend) {
      const fe = this.model.frontend;
      const f = await this.frontend.run({ audio, audio_len: audioLen });
      const len = f[fe.featuresLen];
      feeds = {
        [io.audio]: f[fe.features],
        /* eslint-disable no-undef */
        [io.audioLen]: new (ort().Tensor)(
          'int64',
          BigInt64Array.from(
            Array.from(len.data, (v) => BigInt(typeof v === 'bigint' ? v : Math.round(v))),
          ),
          len.dims,
        ),
        /* eslint-enable no-undef */
      };
    } else feeds = { [io.audio]: audio, [io.audioLen]: audioLen };
    const out = await this.sess.run(feeds);
    const lp = out[io.logProbs];
    const [, , C] = lp.dims;
    const frames = Number(out[io.outLen].data[0]);
    return { data: lp.data, frames, C };
  }

  greedy({ data, frames, C }) {
    const ids = [];
    let prev = -1;
    for (let t = 0; t < frames; t++) {
      let best = 0;
      let bestv = -Infinity;
      const off = t * C;
      for (let c = 0; c < C; c++) {
        const v = data[off + c];
        if (v > bestv) {
          bestv = v;
          best = c;
        }
      }
      if (best !== prev && best !== BLANK) ids.push(best);
      prev = best;
    }
    return ids;
  }

  decode(ids) {
    let s = '';
    for (const id of ids) s += this.vocab[id];
    return s.replace(/▁/g, ' ').trim();
  }

  // mean over used frames of exp(max_c lp[t,c])  (matches Python conf)
  confidence({ data, frames, C }) {
    let sum = 0;
    for (let t = 0; t < frames; t++) {
      let m = -Infinity;
      const off = t * C;
      for (let c = 0; c < C; c++) if (data[off + c] > m) m = data[off + c];
      sum += Math.exp(m);
    }
    return frames ? sum / frames : 0;
  }
}

// A streaming model behind the same face: engines ask for a window and get those rows of the one
// running output. The cost no longer depends on the window, only on the 0.64 s pieces.
class StreamInfer extends Infer {
  constructor(sess, vocab, model) {
    super(sess, vocab, null, model);
    const { chunkFrames, peekHoldRows } = model.stream;
    this.memo = null;
    const { run, inputFrames } = sessionRunner(sess, ort());
    this.stream = { chunkFrames, inputFrames, run, passesPerS: passesPerS(chunkFrames) };
    this.hearing = new StreamHearing({
      run,
      chunkFrames,
      inputFrames,
      holdRows: peekHoldRows,
      onPass: (ms) => {
        if (this.perf.ms.length < 100000) this.perf.ms.push(ms);
        // About as many passes a second as the windowed engine makes of its 4 s window.
        pace.notePass(ms, 4 * SR);
      },
    });
  }

  hear(pcm, samples16k) {
    this.hearing.hear(pcm, samples16k);
  }

  newAudio() {
    this.hearing.reset();
  }

  emissions(buf) {
    return this.hearing.window(buf);
  }

  // One piece from the zero state, for timing (self-test, PC check): the session is not touched.
  async timePiece(k = 0) {
    const x = Float32Array.from(
      { length: this.stream.inputFrames * 80 },
      (_, i) => Math.sin(i + k) - 8,
    );
    const t = performance.now();
    await this.stream.run(x, null);
    return performance.now() - t;
  }
}

module.exports = {
  Infer,
  StreamInfer,
  resampleTo16k,
  heardForComparing,
  // compatibility: the research tools (search-sim.js, analyze-switches.js) still require it as `norm`
  norm: heardForComparing,
  SR,
  BLANK,
  MODEL,
};
