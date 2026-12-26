// The last seconds of sound, kept once for everything that listens, and one model pass over the
// last 10 s a beat. The pangti follower and the search for another Shabad both read that pass,
// where each used to run the model by itself.
const { resampleTo16k, SR } = require('./infer');
const pace = require('./pace');

const FRAME = 640; // samples in a frame of letter scores (40 ms); every window starts on a frame
const KEEP = 20 * SR;
const BEAT = 8192; // samples between two passes (0.512 s)
const WINDOW_S = 10;

class SharedSound {
  constructor(infer) {
    this.infer = infer;
    this.buf = new Float32Array(KEEP);
    this.clear();
  }

  // A new session: nothing heard yet.
  clear() {
    this.n = 0; // samples heard so far
    this.lastChunk = null;
    this.latest = null; // the newest pass
    this.followedAt = null; // when a sound follower last listened
  }

  // A Shabad is being followed by sound (it listened within the last 2 s).
  get following() {
    return this.followedAt != null && this.n - this.followedAt < 2 * SR;
  }

  // The newest beat to listen on. While a Shabad is followed every second one (about one a second)
  // is enough, except when the pangti is about to change (`often`). On a slow computer the beats
  // are as far apart as its pace asks (pace.js).
  beatNow(often = false) {
    const last = Math.floor(this.n / BEAT);
    const paced = Math.ceil((pace.hopS('recognizer', BEAT / SR) * SR) / BEAT);
    return last - (last % Math.max(paced, this.following && !often ? 2 : 1));
  }

  get beat() {
    return this.beatNow();
  }

  // Every listener offers the same chunk of microphone sound: it is kept once.
  push(pcm, inputSr) {
    if (pcm === this.lastChunk) return;
    this.lastChunk = pcm;
    const sound = resampleTo16k(pcm, inputSr);
    this.infer.hear(pcm, sound);
    for (let i = 0; i < sound.length; i += 1) this.buf[(this.n + i) % KEEP] = sound[i];
    this.n += sound.length;
  }

  // The last 10 s up to sample `end`, starting on a frame: { data, frame0 }, or null under 1 s.
  window(end) {
    const have = Math.min(end, KEEP - (this.n - end), WINDOW_S * SR);
    const start = Math.ceil((end - have) / FRAME) * FRAME;
    if (end - start < SR) return null;
    const data = new Float32Array(end - start);
    for (let i = 0; i < data.length; i += 1) data[i] = this.buf[(start + i) % KEEP];
    return { data, frame0: start / FRAME };
  }

  // The letter scores at the newest beat: { data, frames, C, frame0, beat }, or null under 1 s. One
  // model pass a beat, whoever asks first. A streaming model (stream.js) knows a window by the chunk
  // it ends with, so for that one the window ends now.
  pass(beat = this.beat) {
    if (!this.latest || this.latest.beat !== beat) {
      const w = this.window(this.infer.stream ? this.n : beat * BEAT);
      const scores = w
        ? this.infer.emissions(w.data).then((out) => ({ ...out, frame0: w.frame0, beat }))
        : Promise.resolve(null);
      this.latest = { beat, scores };
    }
    return this.latest.scores;
  }
}

const sounds = new WeakMap(); // one for each loaded speech model
function soundOf(infer) {
  if (!sounds.has(infer)) sounds.set(infer, new SharedSound(infer));
  return sounds.get(infer);
}

// The newest `n` frames of a pass.
function newest({ data, frames, C }, n) {
  const from = Math.max(0, frames - n);
  return { data: data.subarray(from * C, frames * C), frames: frames - from, C };
}

module.exports = { SharedSound, soundOf, newest, FRAME, BEAT, WINDOW_S };
