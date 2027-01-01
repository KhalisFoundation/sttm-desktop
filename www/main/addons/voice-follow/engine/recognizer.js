// JS port of karansea_recognize.py KaranseaRecognizer.
const { resampleTo16k, heardForComparing, SR, BLANK } = require('./infer');
const pace = require('./pace');
const { soundOf, newest, FRAME, BEAT, WINDOW_S } = require('./shared-sound');
const { ShabadFinder } = require('./shabad-finder');
const { NameSound } = require('./name-sound');

class Recognizer {
  // newSession: the sound kept from the session before is dropped (not at every new Shabad: what
  // was just heard counts).
  constructor(
    infer,
    { inputSr = 48000, windowS = 10.0, hopS = 0.6, minHyp = 2, newSession = false } = {},
  ) {
    this.infer = infer;
    this.sound = soundOf(infer);
    if (newSession) this.sound.clear();
    this.beat = this.sound.beat;
    this.inputSr = inputSr;
    this.win = Math.floor(windowS * SR);
    this.windowS = windowS;
    this.hopS = hopS;
    this.hop = Math.floor(hopS * SR);
    this.minHyp = minHyp;
    this.buf = new Float32Array(0);
    this.acc = 0;
    this.names = infer.vocab ? NameSound.of({ vocab: infer.vocab, blank: BLANK }) : null;
    this.scores = null; // the letter scores the last text was read from
  }

  // Finds the Shabad being sung from the same sound (shabad-finder.js). Made here and not in
  // engine/index.js because the test drivers build an engine of their own around this class.
  createFinder(ask) {
    return new ShabadFinder(this.infer, ask);
  }

  async push(pcm) {
    const { sound } = this;
    sound.push(pcm, this.inputSr);
    const res = resampleTo16k(pcm, this.inputSr);
    this.win = Math.floor(pace.windowS('recognizer', this.windowS) * SR);
    if (res.length) {
      let merged = new Float32Array(this.buf.length + res.length);
      merged.set(this.buf, 0);
      merged.set(res, this.buf.length);
      if (merged.length > this.win) merged = merged.slice(merged.length - this.win);
      this.buf = merged;
      this.acc += res.length;
    }
    // performance tier; the kirtan pace follows the window this pass will search
    this.hop = Math.floor(pace.hopS('recognizer', this.hopS, this.buf.length / SR) * SR);
    let due = this.acc >= this.hop;
    // While a Shabad is followed by its sound the shared pass is made anyway, and so it is for a
    // window as long as this one: the text is then read from that pass, on its beat.
    const sharing = this.windowS >= WINDOW_S || sound.following;
    if (sharing) {
      due = sound.beat > this.beat;
      this.beat = sound.beat;
      // Afterwards its own clock goes on. For a streaming model it stays on the beat, where a Bani's
      // follower starts: the model answers both at once when they ask at the same moment.
      this.acc = this.infer.stream ? sound.n % BEAT : 0;
    }
    if (!due || this.buf.length < SR) return null;
    const paceScale = pace.searchScale ? pace.searchScale(this.hopS, this.buf.length / SR) : 1;
    this.acc = 0;
    pace.markBeat(pcm);

    // A streaming model has heard it all by now: it answers for this very window at no extra cost.
    const shared = sharing && !this.infer.stream ? await sound.pass() : null;
    const emis = shared
      ? newest(shared, Math.round(this.buf.length / FRAME))
      : await this.infer.emissions(this.buf);
    this.scores = emis;
    const hyp = this.infer.decode(this.infer.greedy(emis));
    if (heardForComparing(hyp).length < this.minHyp) return null;
    const secondsAgo = (frame) => (emis.frames - 1 - frame) * (FRAME / SR);
    return {
      // Guru Sahibaan's names in this window, by their sound: how long ago each began and ended.
      names:
        this.names &&
        this.names.find(emis).map(({ from, to, ...name }) => ({
          ...name,
          from: secondsAgo(from),
          to: secondsAgo(to),
        })),
      text: hyp,
      confidence: Number(this.infer.confidence(emis).toFixed(3)),
      audioSec: Number((this.buf.length / SR).toFixed(1)),
      paceScale,
    };
  }
}

module.exports = { Recognizer };
