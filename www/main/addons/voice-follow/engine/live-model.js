// The speech model as everything that listens holds it. The recognizer, the followers and the Shabad
// finder keep this one object for as long as they live; the model behind it can be changed under them,
// also while listening ("Performance mode" in the Autopilot settings). They keep their Shabad, their
// pangti and the sound they have kept, so the screen stays where it is.
//
// Both models write the same letters (speech-model.js refuses a streaming pack that does not).
const SR = 16000;
const ROW = 640; // samples per output row (40 ms), in both models
const TAIL = 400; // samples a window's end is known by, as in stream.js
const KEEP = 14 * SR; // more than the longest window asked for; what stream.js keeps too

// Where in the kept sound this window ends (0: it does not), the newest place first.
function endIn(sound, buf) {
  const n = Math.min(TAIL, buf.length);
  for (let end = sound.length; end >= n; end -= 1) {
    let i = 0;
    while (i < n && sound[end - n + i] === buf[buf.length - n + i]) i += 1;
    if (i === n) return end;
  }
  return 0;
}

class LiveModel {
  constructor(infer) {
    this.infer = infer;
    this.gate = null; // while the model is being changed: windows asked for wait here
    this.waiting = []; // those windows
    this.passes = new Set(); // windows being answered now
    this.forget();
  }

  // The newest sound, for a streaming model that takes over: it must have heard it to answer.
  forget() {
    this.chunks = []; // [samples at 16 kHz]
    this.kept = 0; // samples in them
    this.total = 0; // samples heard since the microphone opened
    this.lastPcm = null;
  }

  get model() {
    return this.infer.model;
  }

  get vocab() {
    return this.infer.vocab;
  }

  get stream() {
    return this.infer.stream;
  }

  // Only a streaming model has it (pace.js and hwcheck.js ask).
  get timePiece() {
    const { infer } = this;
    return infer.timePiece ? (k) => infer.timePiece(k) : undefined;
  }

  hear(pcm, samples16k) {
    this.infer.hear(pcm, samples16k);
    if (pcm === this.lastPcm || !samples16k.length) return; // each engine hands over the same chunk
    this.lastPcm = pcm;
    this.chunks.push(samples16k);
    this.kept += samples16k.length;
    this.total += samples16k.length;
    while (this.kept - this.chunks[0].length >= KEEP) this.kept -= this.chunks.shift().length;
  }

  newAudio() {
    this.forget();
    this.infer.newAudio();
  }

  emissions(buf) {
    if (this.gate) {
      this.waiting.push(buf);
      return this.gate.then(() => this.emissions(buf));
    }
    const pass = this.infer.emissions(buf);
    const done = () => this.passes.delete(pass);
    this.passes.add(pass);
    pass.then(done, done);
    return pass;
  }

  greedy(scores) {
    return this.infer.greedy(scores);
  }

  decode(ids) {
    return this.infer.decode(ids);
  }

  confidence(scores) {
    return this.infer.confidence(scores);
  }

  perfStats() {
    return this.infer.perfStats();
  }

  // Change to `next`, which is loaded already. The windows asked for meanwhile wait and are answered by
  // the new model; check() is asked with nothing else running, so it can time `next`: false = keep the
  // model in use. The one not kept gives its memory back. Returns whether the model changed.
  async change(next, check = async () => true) {
    let open;
    this.gate = new Promise((ok) => {
      open = ok;
    });
    let changed = false;
    const before = this.infer;
    try {
      await Promise.allSettled([...this.passes]);
      changed = (await check()) !== false;
      if (changed) {
        if (next.stream) this.replayTo(next);
        this.infer = next;
      }
    } catch (e) {
      await next.release();
      throw e;
    } finally {
      this.gate = null;
      this.waiting = [];
      open();
    }
    await (changed ? before : next).release();
    return changed;
  }

  // The kept sound, chunk by chunk as it came, from the start of an output row, so its rows fall where
  // the model before had them. A streaming model finds a window by the chunk it ends with, but one that
  // waits now was asked of the other model and may end inside a chunk: that chunk is handed on in two.
  replayTo(next) {
    next.newAudio();
    const sound = new Float32Array(this.kept);
    const ends = new Set();
    let at = 0;
    this.chunks.forEach((c) => {
      sound.set(c, at);
      at += c.length;
      ends.add(at);
    });
    this.waiting.forEach((buf) => ends.add(endIn(sound, buf)));
    let from = (ROW - ((this.total - this.kept) % ROW)) % ROW;
    [...ends]
      .filter((end) => end > from)
      .sort((x, y) => x - y)
      .forEach((end) => {
        const piece = sound.subarray(from, end);
        // The last chunk goes by its own name: another engine may still hand it over.
        next.hear(end === this.kept ? this.lastPcm : piece, piece);
        from = end;
      });
  }
}

module.exports = { LiveModel };
