// Which Guru Sahib's name is said, by the speech model's letter scores and not by the text it settled on:
// each name is a path through the scores (as in pangti-paths.js), so a letter heard a little wrong costs a
// little, and the names are weighed against each other over the same sound. ਗੁਰੂ has to be heard before
// the name. These are the words of the slides (slidedb.js) as the model may write them, never a pangti.
const SPACE = '▁';
const NEVER = -1e9;
const FLOOR = 4; // the most one frame counts against a name
const NO_SPACE = 0.3; // a word space that is not heard
const LETTER = 1.5; // what each letter of a name is worth: a name counts when its letters cost less than this
const GURU = ['ਗੁਰੂ', 'ਗੁਰ'];
const DHAN = ['ਧੰਨ', 'ਧਨ', 'ਧਨੁ'];
const DHAN_FIT = 0.5;
const DHAN_BEFORE = 35; // Dhan ends at most this many frames (40 ms each) before ਗੁਰੂ: ਸ੍ਰੀ may be between
const AFTER = 12; // another name for the same sound may end this many frames later
const LEAST_FIT = 0.3; // a name is told from here on; how much is needed is up to guruNames.js
// In the order of slidedb.js, dhanguruStrings.
const NAMES = [
  ['ਨਾਨਕ'],
  ['ਅੰਗਦ'],
  ['ਅਮਰਦਾਸ', 'ਅਮਰ ਦਾਸ'],
  ['ਰਾਮਦਾਸ', 'ਰਾਮ ਦਾਸ'],
  ['ਅਰਜਨ', 'ਅਰਜੁਨ'],
  ['ਹਰਿਗੋਬਿੰਦ', 'ਹਰ ਗੋਬਿੰਦ'],
  ['ਹਰਿਰਾਇ', 'ਹਰ ਰਾਇ', 'ਹਰਾਇ'],
  ['ਹਰਿਕ੍ਰਿਸ਼ਨ', 'ਹਰ ਕ੍ਰਿਸ਼ਨ', 'ਹਰਕਿਸ਼ਨ'],
  ['ਤੇਗ ਬਹਾਦਰ', 'ਤੇਗ਼ ਬਹਾਦਰ'],
  ['ਗੋਬਿੰਦ ਸਿੰਘ'],
  ['ਗ੍ਰੰਥ ਸਾਹਿਬ'],
];

class NameSound {
  constructor({ vocab, blank }) {
    this.blank = blank;
    const ids = new Map(vocab.map((ch, i) => [ch, i]));
    const letters = (text) =>
      [...text.normalize('NFD')].flatMap((ch) => (ch === ' ' ? [ids.get(SPACE)] : [ids.get(ch)]));
    this.space = ids.get(SPACE);
    const path = (guru, text) => ({ guru, path: letters(text) });
    this.dhan = DHAN.map((text) => path(null, text));
    this.paths = [];
    NAMES.forEach((spelt, guru) =>
      spelt.forEach((name) =>
        GURU.forEach((first) => this.paths.push(path(guru, `${first} ${name}`))),
      ),
    );
  }

  // For a model that writes one letter at a time; null for any other.
  static of(model) {
    const names = new NameSound(model);
    const known = [...names.paths, ...names.dhan].every((x) => x.path.every((id) => id != null));
    return known ? names : null;
  }

  static costs({ data, frames, C }) {
    const cost = new Float32Array(frames * C);
    for (let t = 0; t < frames; t += 1) {
      let top = -Infinity;
      for (let k = 0; k < C; k += 1) top = Math.max(top, data[t * C + k]);
      for (let k = 0; k < C; k += 1) cost[t * C + k] = Math.max(data[t * C + k] - top, -FLOOR);
    }
    return cost;
  }

  // The best way of each path ending at each frame: gain (what its letters are worth less what they cost).
  ends(paths, cost, { frames, C }) {
    const { blank, space } = this;
    return paths.map(({ guru, path }) => {
      const n = path.length;
      const worth = path.filter((id) => id !== space).length * LETTER;
      // Where each letter is come to from: the blank after the letter before, that letter itself when it is
      // another one, and the same from before a word space that is not heard.
      const into = path.map((id, i) => {
        if (i === 0) return [];
        const ways = [[2 * i - 1, 0]];
        if (path[i - 1] !== id) ways.push([2 * i - 2, 0]);
        if (path[i - 1] === space) {
          ways.push([2 * i - 3, NO_SPACE]);
          if (path[i - 2] !== id) ways.push([2 * i - 4, NO_SPACE]);
        }
        return ways;
      });
      let at = new Float64Array(2 * n).fill(NEVER); // 2i: letter i, 2i + 1: a blank after it
      let from = new Int32Array(2 * n);
      let was = new Float64Array(2 * n).fill(NEVER);
      let wasFrom = new Int32Array(2 * n);
      const gain = new Float32Array(frames);
      const start = new Int32Array(frames);
      let reached = -1; // no letter after this one is on a way that can still count
      for (let t = 0; t < frames; t += 1) {
        [at, was] = [was, at];
        [from, wasFrom] = [wasFrom, from];
        let furthest = 0;
        for (let i = 0; i < n && i <= reached + 2; i += 1) {
          let v = was[2 * i];
          let f = wasFrom[2 * i];
          if (i === 0 && v < 0) {
            v = 0;
            f = t;
          }
          for (let k = 0; k < into[i].length; k += 1) {
            const [step, less] = into[i][k];
            if (was[step] - less > v) {
              v = was[step] - less;
              f = wasFrom[step];
            }
          }
          at[2 * i] = v + cost[t * C + path[i]];
          from[2 * i] = f;
          const stay = was[2 * i + 1] > was[2 * i] ? 2 * i + 1 : 2 * i;
          at[2 * i + 1] = was[stay] + cost[t * C + blank];
          from[2 * i + 1] = wasFrom[stay];
          if (at[2 * i] > -worth || at[2 * i + 1] > -worth) furthest = i;
          else {
            at[2 * i] = NEVER;
            at[2 * i + 1] = NEVER;
          }
        }
        at.fill(NEVER, 2 * Math.min(n, reached + 3));
        reached = furthest;
        gain[t] = worth + at[2 * n - 2];
        start[t] = from[2 * n - 2];
      }
      return { guru, gain, start, worth };
    });
  }

  // The names heard in these scores, in order: [{ guru, from, to (frames), fit (1: every letter), fits (of every
  // name to that sound), dhan }].
  find(scores) {
    const cost = NameSound.costs(scores);
    const ends = this.ends(this.paths, cost, scores);
    const dhans = this.ends(this.dhan, cost, scores);
    const dhanBefore = (at) => {
      for (let t = Math.max(0, at - DHAN_BEFORE); t <= at; t += 1)
        if (dhans.some((d) => d.gain[t] >= DHAN_FIT * d.worth)) return true;
      return false;
    };
    const found = [];
    const free = (a, b) => found.every((x) => b < x.from || a > x.to);
    for (;;) {
      let best = null;
      ends.forEach((e) => {
        for (let t = 0; t < scores.frames; t += 1) {
          if (e.gain[t] > (best ? best.gain : LEAST_FIT * e.worth) && free(e.start[t], t))
            best = {
              guru: e.guru,
              from: e.start[t],
              to: t,
              gain: e.gain[t],
              fit: e.gain[t] / e.worth,
            };
        }
      });
      if (!best) break;
      found.push(best);
    }
    // How well each other name fits the same sound: fits[guru].
    const fits = ({ guru, from, to, fit }) => {
      const of = NAMES.map(() => 0);
      const until = Math.min(scores.frames, to + AFTER);
      ends.forEach((e) => {
        for (let t = from; t < until; t += 1)
          if (e.start[t] < to) of[e.guru] = Math.max(of[e.guru], e.gain[t] / e.worth);
      });
      of[guru] = fit;
      return of;
    };
    return found
      .sort((a, b) => a.from - b.from)
      .map((x) => ({
        guru: x.guru,
        from: x.from,
        to: x.to,
        fit: x.fit,
        fits: fits(x),
        dhan: dhanBefore(x.from),
      }));
  }
}

module.exports = { NameSound, NAMES };
