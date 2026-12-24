// Which Shabad is being sung? The text search only names candidates. This tells how well a Shabad
// explains the letter scores of the last seconds, so that a candidate can be compared with the
// Shabad on screen, with the other candidates and with "none of them".
//
// A candidate has to be sung forwards: each of its letters counts once, so a short phrase repeated
// three times (or misheard three times) is no more proof than hearing it once. Phrases of every
// programme that belong to no Shabad (simran, Fateh, "Dhan Guru Nanak") cost nobody anything, and
// headings are not sung.
/* eslint-disable max-classes-per-file */ // the judge, and what it keeps while reading
const paths = require('./pangti-paths');

const { COSTS, NEVER, TAG, buildPaths, price, topOf } = paths;
const NO_SHABAD = 1; // what each letter heard costs when no Shabad is sung at all
const PHRASES = [
  'ਵਾਹਿਗੁਰੂ',
  'ਵਾਹਿਗੁਰੂ ਜੀ',
  'ਵਾਹਿਗੁਰੂ ਜੀ ਕਾ ਖਾਲਸਾ',
  'ਵਾਹਿਗੁਰੂ ਜੀ ਕੀ ਫਤਹਿ',
  'ਸਤਿਨਾਮੁ ਸ੍ਰੀ ਵਾਹਿਗੁਰੂ',
  'ਧੰਨੁ ਧੰਨੁ',
  'ਧੰਨੁ ਗੁਰੂ ਨਾਨਕ',
  'ਧੰਨੁ ਗੁਰੂ ਨਾਨਕ ਦੇਵ ਸਾਹਿਬ ਜੀ',
  'ਧੰਨੁ ਸ੍ਰੀ ਗੁਰੂ ਨਾਨਕ ਦੇਵ ਜੀ',
  'ਧੰਨੁ ਗੁਰੂ ਰਾਮਦਾਸ ਜੀ',
  'ਧੰਨੁ ਸ੍ਰੀ ਗੁਰੂ ਰਾਮਦਾਸ ਸਾਹਿਬ ਜੀ',
  'ਧੰਨੁ ਸ੍ਰੀ ਗੁਰੂ ਅਰਜਨ ਦੇਵ ਸਾਹਿਬ ਜੀ',
  'ਧੰਨੁ ਸ੍ਰੀ ਗੁਰੂ ਗ੍ਰੰਥ ਸਾਹਿਬ ਜੀ',
  'ਬੋਲੇ ਸੋ ਨਿਹਾਲ ਸਤਿ ਸ੍ਰੀ ਅਕਾਲ',
  'ੴ ਸਤਿਗੁਰ ਪ੍ਰਸਾਦਿ',
];
const HEADING_WORDS = 9; // a longer line with a heading's words in it is a pangti
const isHeading = (words) => words.length <= HEADING_WORDS && paths.HEADING.test(words.join(' '));

// The phrases of every programme, sung over and over while a pangti is held.
class Phrases {
  constructor(phrases) {
    this.paths = phrases;
    this.at = new Float64Array(phrases.letter.length).fill(NEVER);
    this.line = new Int32Array(phrases.letter.length); // the pangti held meanwhile
    this.out = NEVER; // the best score at the end of a phrase...
    this.outLine = 0; // ...and its pangti
  }

  // One frame. `held` is the best score of holding a pangti, `heldLine` that pangti.
  step(cost, held, heldLine) {
    const { at, line } = this;
    const { letter, direct, first, end } = this.paths;
    const again = this.out > held - COSTS.enterPhrase;
    const start = again ? this.out : held - COSTS.enterPhrase;
    const startLine = again ? this.outLine : heldLine;
    this.out = NEVER;
    for (let i = 0; i < first.length; i += 1) {
      // From the end: a step is reached from the ones before it as they were in the last frame.
      for (let s = end[i] - 1; s >= first[i]; s -= 1) {
        let from = s;
        if (s > first[i] && at[s - 1] > at[from]) from = s - 1;
        if (direct[s] && at[s - 2] > at[from]) from = s - 2;
        const enters = s === first[i] + 1 && start > at[from];
        at[s] = (enters ? start : at[from]) + cost[letter[s]];
        line[s] = enters ? startLine : line[from];
        if (s >= end[i] - 2 && at[s] > this.out) {
          this.out = at[s];
          this.outLine = line[s];
        }
      }
    }
  }
}

// One Shabad against one window of sound: the best way of singing its pangtis that explains the
// letters heard.
class Reading extends paths.Singing {
  constructor(judge, song, { before, once }) {
    super(song.paths, COSTS, judge);
    Object.assign(this, { song, before, once, phrases: new Phrases(judge.phrases) });
  }

  // The frames of `heard` from `from` on. Returns the best score after each.
  run(heard, from) {
    const { before, held, heldTag, phrases } = this;
    const peaks = new Float64Array(heard.frames);
    held.fill(before ? NEVER : 0);
    heldTag.fill(from * TAG);
    for (let t = from; t < heard.frames; t += 1) {
      const cost = heard.costs[t];
      let start = NEVER; // coming from the other Shabad now
      if (before) start = t > from ? before[t - 1] : 0;
      const top = topOf(held);
      phrases.step(cost, held[top], top);
      this.begin();
      peaks[t] = NEVER;
      for (let l = 0; l < this.lines; l += 1) {
        this.entering(l, start, t);
        const step = this.sing(l, cost);
        const stay = held[l] - (heard.isNew[t] ? COSTS.other : 0);
        const leaves = this.at[step] - COSTS.enterOther;
        if (leaves > stay) heldTag[l] = this.tag[step];
        held[l] = Math.max(stay, leaves, phrases.outLine === l ? phrases.out : NEVER);
        peaks[t] = Math.max(peaks[t], held[l], this.at[step]);
      }
    }
    return peaks;
  }

  // The best way into pangti `l`: from the other Shabad (`start`, at frame `t`), from a pangti
  // before it, or (not `once`) from anywhere and once more from its own start.
  entering(l, start, t) {
    const { leave, leaveTag, any } = this;
    const { next, skip, rahao, far, prev, same } = COSTS;
    this.enter = start;
    this.enterTag = t * TAG;
    const from = (k, cost) => {
      if (leave[k] - cost > this.enter) {
        this.enter = leave[k] - cost;
        this.enterTag = leaveTag[k] - (leaveTag[k] % TAG); // a new pangti: no letter heard yet
      }
    };
    if (l > 0) from(l - 1, next);
    if (l > 1) from(l - 2, skip);
    if (this.once) return;
    from(any, this.song.rahao[l] ? rahao : far);
    if (l + 1 < this.lines) from(l + 1, prev);
    if (leave[l] - same >= this.enter) {
      this.enter = leave[l] - same;
      this.enterTag = leaveTag[l]; // sung again: its letters still count
    }
  }
}

class ShabadJudge {
  constructor({ vocab, blank }) {
    this.ids = paths.letterIds(vocab);
    this.blank = blank;
    this.space = this.ids.get(paths.SPACE);
    this.phrases = buildPaths(
      PHRASES.map((p) => p.split(' ')),
      this.ids,
      blank,
    );
  }

  // The pangtis of a Shabad (the words of each, exactly as the database gives them), made ready for
  // `explain`.
  song(pangtis) {
    const rahao = paths.rahaoPangtis(pangtis);
    const all = pangtis.map((_, i) => i);
    const sung = all.filter((i) => !isHeading(pangtis[i]));
    const of = sung.length ? sung : all;
    return {
      of, // each pangti's place in the Shabad
      rahao: of.map((i) => rahao[i]),
      paths: buildPaths(
        of.map((i) => pangtis[i]),
        this.ids,
        this.blank,
      ),
    };
  }

  // A window of letter scores ({ data, frames, C }) made ready once for every Shabad compared on
  // it: what each letter costs in each frame, and whether a new letter begins there.
  hear({ data, frames, C }) {
    const costs = [];
    const isNew = [];
    let last = this.blank;
    for (let t = 0; t < frames; t += 1) {
      costs.push(new Float32Array(C));
      const heard = price(data.subarray(t * C, (t + 1) * C), costs[t], this.space);
      isNew.push(heard !== this.blank && heard !== last);
      last = heard;
    }
    return { frames, costs, isNew };
  }

  // How well `song` explains the frames from `from` on (0 = every letter). With `before` (the best
  // scores of another Shabad, frame by frame) the singer may have moved from that one to this one
  // at any moment. `once`: forwards only. Returns { score, line: the pangti sung last, since: the
  // frame the Shabad began, peaks: the best score by frame }.
  explain(song, heard, from, { before = null, once = false } = {}) {
    const reading = new Reading(this, song, { before, once });
    const peaks = reading.run(heard, from);
    const best = song.of.map((line, l) => ({ line, ...reading.best(l) }));
    const { line, score, tag } = best[topOf(best.map((b) => b.score))];
    return { score, line, since: Math.floor(tag / TAG), peaks };
  }

  // The same for "no Shabad is sung": every letter counts against it, unless it belongs to a phrase
  // of every programme.
  none(heard, from, before = null) {
    const phrases = new Phrases(this.phrases);
    const peaks = new Float64Array(heard.frames);
    let score = before ? NEVER : 0;
    for (let t = from; t < heard.frames; t += 1) {
      phrases.step(heard.costs[t], score, 0);
      if (before) score = Math.max(score, t > from ? before[t - 1] : 0);
      score = Math.max(score - (heard.isNew[t] ? NO_SHABAD : 0), phrases.out);
      peaks[t] = score;
    }
    return { score, peaks };
  }
}

module.exports = { ShabadJudge };
