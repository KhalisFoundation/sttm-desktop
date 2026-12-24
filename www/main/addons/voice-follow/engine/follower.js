// Follows the singer through a Shabad: which pangti is being sung, and which word of it. Every
// pangti is scored against the sound itself (sound-tracker.js), not against recognised text.
// push(pcm) -> { verseIndex, verseId, wordIndex, lineIndex, confidence } | null.
const { heardForComparing, MODEL, SR } = require('./infer');
const { partialRatio } = require('./fuzz');
const { Compared, ComparedJoin } = require('./compared');
const { SoundTracker } = require('./sound-tracker');
const { soundOf, newest, FRAME } = require('./shared-sound');

const SETTLE_FRAMES = 100; // the newest 4 s of a window are scored again with the next one
const CLOSE = 6; // another pangti explains the sound almost as well: listen twice as often
const MIN_CONFIDENCE = 0.45; // the tracker's evidence is enough to show the pangti (UI_MOVE_CONF)
const MIN_HEARD = 3; // letters: below it the recognised text says nothing

class Follower {
  // _sp: the tokenizer, which this follower does not need (its callers pass it).
  // newSession: the microphone was just started, so sound kept from before it is dropped.
  constructor(infer, _sp, lines, { inputSr = 48000, newSession = false } = {}) {
    this.infer = infer;
    this.inputSr = inputSr;
    this.sound = soundOf(infer);
    if (newSession) this.sound.clear();
    this.verseIds = lines.map((l) => l.verseId);
    const pangtis = lines.map((l) => l.words || []);
    this.tracker = new SoundTracker(pangtis, MODEL);
    // Each pangti's words exactly as given, read through a view that skips spaces, dandas and
    // numbers while comparing (the pangti is not changed or rebuilt).
    this.linesCmp = pangtis.map((words) => new ComparedJoin(words.map((w) => new Compared(w))));
    this.word = { line: null, index: -1 }; // how far the pangti has been sung
    this.settled = 0; // frames up to here are final
    this.beat = -1; // the last beat listened to
    // Bound here: test wrappers built with Object.create(follower) must still move THIS
    // follower, not set fields on the wrapper.
    this.seek = this.seek.bind(this);
  }

  // The pangti shown, or null.
  get cur() {
    return this.tracker.cur;
  }

  // The last 4 s of sound, for the follower that takes over (FollowerV2.adopt).
  get buf() {
    const heard = this.sound.window(this.sound.n);
    return heard ? heard.data.slice(-4 * SR) : new Float32Array(0);
  }

  // The sevadaar moved the screen to `line`: follow on from there, by what is sung from now on.
  seek(line) {
    if (!(line in this.verseIds)) return false;
    this.tracker.seek(line);
    this.word = { line, index: -1 };
    this.settled = Math.floor(this.sound.n / FRAME);
    return true;
  }

  async push(pcm) {
    const { sound, tracker, word } = this;
    sound.push(pcm, this.inputSr);
    sound.followedAt = sound.n;
    const beat = sound.beatNow(tracker.lead < CLOSE);
    if (beat <= this.beat) return null;
    this.beat = beat;
    const scores = await sound.pass(this.infer, beat);
    if (!scores) return null;

    const from = Math.max(0, this.settled - scores.frame0);
    const settled = Math.max(from, scores.frames - SETTLE_FRAMES);
    const line = tracker.hear(scores, from, settled);
    this.settled = scores.frame0 + settled;
    if (line == null) return null;

    if (line !== word.line) Object.assign(word, { line, index: -1 });
    word.index = Math.max(word.index, tracker.word);
    return {
      verseIndex: line,
      verseId: this.verseIds[line],
      wordIndex: word.index,
      lineIndex: line,
      confidence: Number(Math.max(MIN_CONFIDENCE, this.fit(scores, line)).toFixed(3)),
    };
  }

  // How well the last 4 s of recognised text fit the pangti shown (the confidence the app has
  // always shown).
  fit(scores, line) {
    const heard = heardForComparing(
      this.infer.decode(this.infer.greedy(newest(scores, SETTLE_FRAMES))),
    );
    return heard.length < MIN_HEARD ? 0 : partialRatio(heard, this.linesCmp[line]) / 100;
  }
}

module.exports = { Follower };
