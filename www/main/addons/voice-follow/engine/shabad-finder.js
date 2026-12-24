// Finds the Shabad being sung from the sound itself, next to the app's own rules (which read the
// recognised text). On every beat of the shared model pass it asks how well the Shabad on screen
// explains the last seconds, and how well the Shabads named by the text search do
// (shabad-judge.js). It speaks up only when one of them is clearly better than the one on screen,
// than any other, and than "no Shabad at all", several looks in a row.
const { ShabadJudge } = require('./shabad-judge');
const { topOf } = require('./pangti-paths');
const { MODEL } = require('./infer');
const { soundOf, newest, FRAME } = require('./shared-sound');

const FPS = 25; // frames of letter scores in a second
const NAMED = 4; // Shabads taken from the text search, for the whole window and for its last 5 s
const RECENT_S = 5;
const MIN_S = 0.8; // of sound since the Shabad on screen came up
// How much better the best Shabad must explain the sound...
const HEARD = 9; // ...than "nothing is sung", to count as heard at all, or to be the first page
const OVER_NONE = 8; // ...the same, when another Shabad is on screen
const OVER = 16; // ...than the one on screen
const LEAD = 6; // ...than the second best
const LOOKS = 2; // ...so many looks in a row
const SETTLED_S = 30; // on screen for this long and heard, a Shabad has proved itself: more looks needed
const SETTLED_LOOKS = 4;
const CLEAR = 0.85; // how sure the model must be of the new Shabad's letters (mean probability)
const KEEP_SONGS = 64;

class ShabadFinder {
  // search(text, n) -> [{ shabadId }], load(id) -> { verses: [{ verseId, words }] }, same(a, b) ->
  // whether two Shabads are one Gurbani text stored twice (each may be a promise).
  constructor(infer, { search, load, same }) {
    this.infer = infer;
    this.sound = soundOf(infer);
    this.ask = { search, load, same };
    this.judge = new ShabadJudge(MODEL);
    this.songs = new Map();
    this.beat = -1;
    this.onScreen = null;
    this.since = 0; // the frame the Shabad on screen came up
    this.wasHeard = false; // and whether it has been heard since
    this.streak = { id: null, looks: 0 };
  }

  // What the projector shows now: a Shabad's id, null for none, or anything else, which is left
  // alone.
  see(onScreen) {
    if (onScreen === this.onScreen) return;
    this.onScreen = onScreen;
    this.since = Math.round(this.sound.n / FRAME);
    this.wasHeard = false;
    this.streak = { id: null, looks: 0 };
  }

  // After each piece of sound. Returns null, or the Shabad to show: { shabadId, verseId }.
  async look(onScreen) {
    this.see(onScreen);
    if (onScreen !== null && typeof onScreen !== 'number') return null;
    if (this.sound.beat <= this.beat) return null;
    const scores = await this.sound.pass();
    if (!scores || scores.beat <= this.beat) return null;
    this.beat = scores.beat;
    const from = Math.max(0, this.since - scores.frame0);
    if (scores.frames - from < MIN_S * FPS) return null;

    const heard = this.judge.hear(scores);
    const found = await (onScreen === null
      ? this.first(scores, heard, from)
      : this.change(scores, heard, from));
    const id = found ? found.id : null;
    this.streak = { id, looks: id === this.streak.id ? this.streak.looks + 1 : 1 };
    const end = scores.frame0 + scores.frames;
    const settled = this.wasHeard && end - this.since >= SETTLED_S * FPS;
    if (!found || this.streak.looks < (settled ? SETTLED_LOOKS : LOOKS)) return null;
    if (this.clearness(scores, found.since) < CLEAR) return null;
    return { shabadId: id, verseId: found.song.verseIds[found.line] };
  }

  async first(scores, heard, from) {
    const none = this.judge.none(heard, from);
    if (none.score > -HEARD) return null; // too little heard
    const best = await this.best(await this.named(scores, from), heard, from, none.peaks);
    return best && best.score - none.score >= HEARD && best.lead >= LEAD ? best : null;
  }

  // Another Shabad, if it explains the sound clearly better than the one on screen.
  async change(scores, heard, from) {
    const { onScreen } = this;
    const now = this.judge.explain(await this.song(onScreen), heard, from);
    if (!this.wasHeard) {
      this.wasHeard = now.score - this.judge.none(heard, from).score >= HEARD;
    }
    if (now.score > -OVER) return null; // the Shabad on screen is what is sung
    const ids = (await this.named(scores, from)).filter((id) => id !== onScreen);
    const copies = await Promise.all(ids.map((id) => this.ask.same(id, onScreen)));
    const others = ids.filter((_, i) => !copies[i]);
    const none = this.judge.none(heard, from, now.peaks);
    const best = await this.best(others, heard, from, now.peaks);
    return best &&
      best.score - now.score >= OVER &&
      best.score - none.score >= OVER_NONE &&
      best.lead >= LEAD
      ? best
      : null;
  }

  // The Shabads the text search names for what was heard.
  async named(scores, from) {
    const whole = scores.frames - from;
    const hits = await Promise.all(
      [...new Set([whole, Math.min(whole, RECENT_S * FPS)])].map((n) =>
        this.ask.search(this.infer.decode(this.infer.greedy(newest(scores, n))), NAMED),
      ),
    );
    return [...new Set(hits.flatMap((list) => (list || []).map(({ shabadId }) => shabadId)))];
  }

  // The Shabad that explains the sound best, sung forwards, and its lead over the next one that is
  // not its copy.
  async best(ids, heard, from, before) {
    const songs = await Promise.all(ids.map((id) => this.song(id)));
    const [first, ...others] = ids
      .map((id, i) => ({ id, song: songs[i] }))
      .filter(({ song }) => song.of.length)
      .map((it) => ({ ...it, ...this.judge.explain(it.song, heard, from, { before, once: true }) }))
      .sort((x, y) => y.score - x.score);
    if (!first) return null;
    const copies = await Promise.all(others.map(({ id }) => this.ask.same(id, first.id)));
    const next = others.find((_, i) => !copies[i]);
    return { ...first, lead: next ? first.score - next.score : Infinity };
  }

  async song(id) {
    if (!this.songs.has(id)) {
      const { verses } = await this.ask.load(id);
      const song = this.judge.song(verses.map((v) => v.words));
      song.verseIds = verses.map((v) => v.verseId);
      this.songs.set(id, song);
      if (this.songs.size > KEEP_SONGS) this.songs.delete(this.songs.keys().next().value);
    }
    return this.songs.get(id);
  }

  // How sure the model was of the letters it heard from frame `start` on.
  clearness({ data, frames, C }, start) {
    const { blank, space } = this.judge;
    let sum = 0;
    let letters = 0;
    let last = -1;
    for (let t = start; t < frames; t += 1) {
      const top = topOf(data.subarray(t * C, (t + 1) * C));
      if (top !== blank && top !== space && top !== last) {
        sum += Math.exp(data[t * C + top]);
        letters += 1;
      }
      last = top;
    }
    return letters ? sum / letters : 0;
  }
}

module.exports = { ShabadFinder };
