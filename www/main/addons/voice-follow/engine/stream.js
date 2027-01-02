/* global BigInt64Array */
// Streaming speech model: every second of audio is heard once.
//
// The windowed engine (infer.js) hears the last 10 s or 4 s again every half or quarter second. A causal
// model (Zipformer v1, trained for streaming) can keep its state instead: 0.64 s pieces go in one after
// another and their output is final. The recognizer and the followers still ask for "the last 10 s" or
// "the last 4 s"; they get those rows of the one running output, so none of their rules change.
//
// The newest audio is always inside an unfinished piece. When an engine asks, that piece is heard early
// from the saved state (its missing frames filled with the last ones), the state it leaves is thrown
// away, and its last rows are held back because they lack the audio after them ("peek"). Without this the
// screen would run about half a second behind.
//
// Only audio and the model's output are handled here; no Gurbani text.
//
// A pack turns it on with model.json "stream": { "chunkFrames": 64, "peekHoldRows": 3 }. The ONNX takes
// `x` [1, chunkFrames + look-ahead, 80] plus its state tensors, and gives the letter probabilities and new_<state>.
const SR = 16000;
const FRAME = 160; // samples per feature frame (10 ms)
const WIN = 400; // samples a frame looks at...
const LEFT = (WIN - FRAME) / 2; // ...starting this far before its own 10 ms
const NFFT = 512;
const MELS = 80;
const SUB = 4; // feature frames per output row (40 ms)
const ROW = FRAME * SUB; // samples per output row
const KEEP_S = 14; // seconds of output kept: more than the longest window asked for
const PEEK_MIN_FRAMES = 10;

// ---- Kaldi-style log-mel features (the same as in the windowed pack), one frame at a time ----
const window = Float64Array.from(
  { length: WIN },
  (_, i) => (0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (WIN - 1))) ** 0.85,
);
const melWeights = (() => {
  const mel = (f) => 1127 * Math.log(1 + f / 700);
  const lo = mel(20);
  const step = (mel(7600) - lo) / (MELS + 1);
  return Array.from({ length: MELS }, (_, b) => {
    const l = lo + b * step;
    const w = [];
    for (let k = 0; k < NFFT / 2; k += 1) {
      const m = mel((k * SR) / NFFT);
      if (m > l && m < l + 2 * step) {
        w.push([k, Math.fround(m <= l + step ? (m - l) / step : (l + 2 * step - m) / step)]);
      }
    }
    return w;
  });
})();
const cosT = Float64Array.from({ length: NFFT / 2 }, (_, i) => Math.cos((2 * Math.PI * i) / NFFT));
const sinT = Float64Array.from({ length: NFFT / 2 }, (_, i) => Math.sin((2 * Math.PI * i) / NFFT));
const bitrev = Uint16Array.from({ length: NFFT }, (_, i) => {
  let r = 0;
  for (let b = 1, x = i; b < NFFT; b *= 2, x = Math.floor(x / 2)) r = r * 2 + (x % 2);
  return r;
});

/* eslint-disable no-param-reassign */
function fft(re, im) {
  for (let i = 0; i < NFFT; i += 1) {
    const j = bitrev[i];
    if (j > i) {
      [re[i], re[j]] = [re[j], re[i]];
      [im[i], im[j]] = [im[j], im[i]];
    }
  }
  for (let size = 2; size <= NFFT; size *= 2) {
    const half = size / 2;
    const step = NFFT / size;
    for (let a = 0; a < NFFT; a += size) {
      for (let k = 0; k < half; k += 1) {
        const c = cosT[k * step];
        const s = sinT[k * step];
        const p = a + k;
        const q = p + half;
        const tr = re[q] * c + im[q] * s;
        const ti = im[q] * c - re[q] * s;
        re[q] = re[p] - tr;
        im[q] = im[p] - ti;
        re[p] += tr;
        im[p] += ti;
      }
    }
  }
}

/* eslint-enable no-param-reassign */

// at(i): sample i of the frame (0..WIN-1) -> Float32Array(80)
function melFrame(at) {
  const re = new Float64Array(NFFT);
  const im = new Float64Array(NFFT);
  let mean = 0;
  for (let i = 0; i < WIN; i += 1) {
    re[i] = at(i);
    mean += re[i];
  }
  mean /= WIN;
  for (let i = WIN - 1; i > 0; i -= 1) {
    re[i] = (re[i] - mean - 0.97 * (re[i - 1] - mean)) * window[i];
  }
  re[0] = (re[0] - mean) * 0.03 * window[0];
  fft(re, im);
  const out = new Float32Array(MELS);
  for (let b = 0; b < MELS; b += 1) {
    let e = 0;
    const w = melWeights[b];
    for (let j = 0; j < w.length; j += 1) {
      const k = w[j][0];
      e += (re[k] * re[k] + im[k] * im[k]) * w[j][1];
    }
    out[b] = Math.log(Math.max(e, 1.1920929e-7));
  }
  return out;
}

// ---- the running output ----
// run(x: Float32Array(inputFrames * 80), state, early) -> { rows: Float32Array, classes, state }: one
// model pass (early: the state it leaves is not wanted).
class StreamHearing {
  constructor({ run, chunkFrames, inputFrames, holdRows, onPass = () => {} }) {
    this.run = run;
    this.chunkFrames = chunkFrames;
    this.inputFrames = inputFrames;
    this.holdRows = holdRows;
    this.onPass = onPass;
    this.lane = Promise.resolve(); // model passes, one at a time and in order
    this.epoch = 0;
    this.reset();
  }

  // A new listening session: nothing heard before it counts.
  reset() {
    this.epoch += 1;
    this.audio = new Float32Array(SR * KEEP_S * 2);
    this.audioFrom = 0; // sample number of audio[0]
    this.total = 0; // samples heard
    this.lastPcm = null;
    this.ends = []; // totals after each of the latest pushes
    this.frames = new Map(); // feature frame number -> 80 values
    this.frameCount = 0;
    this.chunks = 0; // finished pieces
    this.state = null; // null = the model's zero state
    this.rows = new Map(); // finished piece number -> its rows
    this.peeked = null;
    this.classes = 0;
  }

  // Both engines hand over every chunk they get; the same chunk is heard once.
  hear(pcm, samples16k) {
    if (pcm === this.lastPcm || !samples16k.length) return;
    // A computer that fell far behind hands over a long stretch at once: heard piece by piece.
    for (let from = 0; samples16k.length > SR * KEEP_S && from < samples16k.length; from += SR) {
      const piece = samples16k.subarray(from, from + SR);
      this.hear(piece, piece);
    }
    this.lastPcm = pcm;
    if (samples16k.length > SR * KEEP_S) return;
    let at = this.total - this.audioFrom;
    if (at + samples16k.length > this.audio.length) {
      const keepFrom = Math.max(this.audioFrom, this.total - SR * KEEP_S);
      this.audio.copyWithin(0, keepFrom - this.audioFrom, at);
      this.audioFrom = keepFrom;
      at = this.total - keepFrom;
    }
    this.audio.set(samples16k, at);
    this.total += samples16k.length;
    this.ends.push(this.total);
    if (this.ends.length > 400) this.ends.splice(0, 200);
    // Frames whose audio is all in. The first ones look back before the start: mirrored, as in training.
    const ready = Math.floor((this.total - WIN + LEFT) / FRAME) + 1;
    for (; this.frameCount < ready; this.frameCount += 1) {
      const s = this.frameCount * FRAME - LEFT;
      this.frames.set(
        this.frameCount,
        melFrame((i) => this.audio[(s + i < 0 ? -(s + i) - 1 : s + i) - this.audioFrom]),
      );
    }
  }

  // Where a window ends in the audio heard: nearly always now; a caller that waited may hold an older one.
  endOf(buf) {
    const n = Math.min(400, buf.length);
    const same = (end) => {
      const s = end - this.audioFrom - n;
      if (s < 0) return false;
      for (let i = 0; i < n; i += 1)
        if (this.audio[s + i] !== buf[buf.length - n + i]) return false;
      return true;
    };
    for (let i = this.ends.length - 1; i >= 0; i -= 1) if (same(this.ends[i])) return this.ends[i];
    return this.total;
  }

  input(from, have) {
    const x = new Float32Array(this.inputFrames * MELS);
    for (let i = 0; i < have; i += 1) x.set(this.frames.get(from + i), i * MELS);
    if (have < this.inputFrames) {
      const pad = new Float32Array(MELS);
      for (let b = 0; b < MELS; b += 1) {
        for (let k = 1; k <= 3; k += 1) pad[b] += this.frames.get(from + have - k)[b] / 3;
      }
      for (let i = have; i < this.inputFrames; i += 1) x.set(pad, i * MELS);
    }
    return x;
  }

  // The rows of the running output inside this window, as far as they can be known now.
  window(buf) {
    const end = this.endOf(buf);
    const { epoch } = this;
    const job = this.lane.then(() => this.answer(buf.length, end, epoch));
    this.lane = job.catch(() => {});
    return job;
  }

  async answer(length, end, epoch) {
    const { chunkFrames, inputFrames } = this;
    const gone = () => epoch !== this.epoch; // the session ended while this one waited
    const nothing = () => {
      const C = this.classes || 1;
      const data = new Float32Array(C).fill(-30);
      data[0] = 0;
      return { data, frames: 1, C };
    };
    if (gone()) return nothing();
    const ready = Math.min(this.frameCount, Math.floor((end - WIN + LEFT) / FRAME) + 1);
    while (this.chunks * chunkFrames + inputFrames <= ready) {
      const from = this.chunks * chunkFrames;
      // eslint-disable-next-line no-await-in-loop
      const out = await this.pass(this.input(from, inputFrames), this.state);
      if (gone()) return nothing();
      this.state = out.state;
      this.classes = out.classes;
      this.rows.set(this.chunks, out.rows);
      this.chunks += 1;
      for (let i = from; i < from + chunkFrames; i += 1) this.frames.delete(i);
      this.rows.delete(this.chunks - 1 - Math.ceil((KEEP_S * SR) / (chunkFrames * FRAME)));
    }
    const per = chunkFrames / SUB; // rows per piece
    const done = this.chunks * per;
    const have = Math.max(0, Math.min(inputFrames, ready - this.chunks * chunkFrames));
    const extra = Math.max(0, Math.min(per, Math.floor(have / SUB) - this.holdRows));
    const from = Math.ceil((end - length) / ROW);
    const to = Math.min(Math.floor(end / ROW), done + (have >= PEEK_MIN_FRAMES ? extra : 0));
    let early = null;
    if (to > done && have >= PEEK_MIN_FRAMES) {
      const key = `${this.chunks}:${have}`;
      if (!this.peeked || this.peeked.key !== key) {
        const out = await this.pass(this.input(this.chunks * chunkFrames, have), this.state, true);
        if (gone()) return nothing();
        this.classes = out.classes;
        this.peeked = { key, rows: out.rows };
      }
      early = this.peeked.rows;
    }
    const first = Math.max(from, (this.chunks - this.rows.size) * per, 0);
    if (to <= first) return nothing();
    const C = this.classes;
    const data = new Float32Array((to - first) * C);
    for (let r = first; r < to; r += 1) {
      const src = r < done ? this.rows.get(Math.floor(r / per)) : early;
      const k = (r % per) * C;
      data.set(src.subarray(k, k + C), (r - first) * C);
    }
    return { data, frames: to - first, C };
  }

  async pass(x, state, early) {
    const t0 = performance.now();
    const out = await this.run(x, state, early);
    this.onPass(performance.now() - t0);
    return out;
  }
}

// The model session as StreamHearing's run(): zero state on null, state tensors handed on untouched.
function sessionRunner(sess, ort) {
  const inputs = sess.inputMetadata.map((m) => ({
    name: m.name,
    type: m.type,
    dims: (m.shape || []).map((d) => (typeof d === 'number' && d >= 0 ? d : 1)),
  }));
  const x = inputs.find((i) => i.name === 'x');
  const states = inputs.filter((i) => i.name !== 'x');
  if (!x || !states.length) throw new Error('stream: the model has no x input or no state');
  // The one output that is not a state (`ctc_log_probs` in Khalis's export, `log_probs` in icefall's).
  const probs = sess.outputNames.find((n) => !n.startsWith('new_'));
  const want = [probs, ...states.map((s) => `new_${s.name}`)];
  const zeros = () =>
    states.map((s) => {
      const n = s.dims.reduce((a, b) => a * b, 1);
      return new ort.Tensor(
        s.type,
        s.type === 'int64' ? new BigInt64Array(n) : new Float32Array(n),
        s.dims,
      );
    });
  const run = async (data, state, early = false) => {
    const st = state || zeros();
    const feeds = { x: new ort.Tensor('float32', data, x.dims) };
    states.forEach((s, i) => {
      feeds[s.name] = st[i];
    });
    const out = await sess.run(feeds, early ? [probs] : want);
    const lp = out[probs];
    return {
      rows: lp.data,
      classes: lp.dims[2],
      state: early ? null : states.map((s) => out[`new_${s.name}`]),
    };
  };
  return { run, inputFrames: x.dims[1] };
}

// Passes per second of audio while following: 1.56 finished pieces and an early look at each of the
// four follower steps (the recognizer shares two of them). For the PC checks.
const passesPerS = (chunkFrames) => 100 / chunkFrames + 4;

module.exports = { StreamHearing, sessionRunner, melFrame, passesPerS, ROW };
