// Where in the Shabad is the singer? All pangtis are scored against the sound itself, frame by
// frame (pangti-paths.js). Moving on, repeating a pangti, going back to the rahao and singing
// something that is in no pangti (alaap, simran, talk) are part of the score, so nothing has to be
// turned into text first and compared afterwards.
const paths = require('./pangti-paths');

const { MOST_LETTERS, NEVER, SPACE, buildPaths, price, topOf } = paths;
const COSTS = {
  ...paths.COSTS,
  proofLetters: 2,
  visited: 0.5, // to a pangti sung before, from anywhere: this much less
  lock: 4, // the first pangti shown must lead every other by this much
  margin: 3, // a new pangti must lead the one on screen by this much
};
const SIMRAN = 'ਵਾਹਿਗੁਰੂ';

class SoundTracker extends paths.Singing {
  // pangtis: the words of each pangti, exactly as the database gives them. vocab: the model's
  // letters.
  constructor(pangtis, { vocab, blank }) {
    const ids = paths.letterIds(vocab);
    super(buildPaths(pangtis, ids, blank), COSTS, { blank, space: ids.get(SPACE) });
    this.rahao = paths.rahaoPangtis(pangtis);
    this.simran = buildPaths([[SIMRAN]], ids, blank);
    this.inSimran = pangtis.map(() => new Float64Array(this.simran.letter.length).fill(NEVER));
    this.cost = new Float64Array(Math.max(vocab.length, blank + 1)); // the blank may come last
    this.lastHeard = blank;
    this.seen = new Uint8Array(this.lines);
    this.cur = null; // the pangti to show
    this.lead = Infinity; // how much better it explains the sound than the best other one
    this.word = -1; // its word being sung (-1: not known)
  }

  // The sevadaar moved the screen to `line`: carry on from there.
  seek(line) {
    this.at.fill(NEVER);
    this.inSimran.forEach((h) => h.fill(NEVER));
    this.held.fill(-COSTS.far);
    this.held[line] = 0;
    this.heldTag.fill(0);
    this.heldTag[line] = MOST_LETTERS;
    this.cur = line;
    this.lead = Infinity;
    this.seen[line] = 1;
  }

  // One window of letter scores: { data, frames, C: letters a frame }. Its frames `from`..`settled`
  // will not change any more; the newer ones are heard better with the next window, so they count
  // for now and are scored again then. Returns the pangti to show, or null.
  hear({ data, frames, C }, from, settled) {
    const step = (t) => this.step(data.subarray(t * C, (t + 1) * C));
    for (let t = from; t < settled; t += 1) step(t);
    const kept = this.save();
    for (let t = settled; t < frames; t += 1) step(t);
    this.choose();
    Object.assign(this, kept);
    return this.cur;
  }

  choose() {
    const standing = Array.from({ length: this.lines }, (_, l) => this.best(l).score);
    const lead = (line) => standing[line] - Math.max(...standing.filter((_, l) => l !== line));
    const top = topOf(standing);
    const moves =
      this.cur == null
        ? lead(top) >= COSTS.lock
        : standing[top] - standing[this.cur] >= COSTS.margin;
    if (moves) this.cur = top;
    if (this.cur == null) return;
    this.seen[this.cur] = 1;
    this.lead = lead(this.cur);
    this.word = this.wordOf(this.cur);
  }

  wordOf(line) {
    const { first, end, wordStart } = this.paths;
    const step = first[line] + topOf(this.at.subarray(first[line], end[line]));
    if (this.at[step] < this.held[line] - 20) return -1;
    let word = -1;
    for (let s = first[line]; s <= step; s += 1) word += wordStart[s];
    return Math.max(0, word);
  }

  // One frame of letter scores (logarithms).
  step(scores) {
    const { cost, held, heldTag, blank } = this;
    const heard = price(scores, cost, this.space);
    const isNew = heard !== blank && heard !== this.lastHeard;
    this.lastHeard = heard;
    this.begin();
    for (let l = 0; l < this.lines; l += 1) {
      this.entering(l);
      const step = this.sing(l, cost);
      // Held: still, from the pangti's own path, or back from simran.
      const simran = this.singSimran(l);
      const stay = held[l] - (isNew ? COSTS.other : 0);
      const from = this.at[step] - COSTS.enterOther;
      held[l] = Math.max(stay, from, simran);
      if (from > stay && from >= simran) heldTag[l] = this.tag[step];
    }
  }

  // The best way into pangti `l`: from the pangtis next to it, from anywhere, or once more from its
  // start.
  entering(l) {
    const { leave, lines } = this;
    const { far, visited, rahao, next, skip, prev, same } = COSTS;
    const any = leave[this.any];
    let best = any - far + (this.seen[l] ? visited : 0);
    if (this.rahao[l]) best = Math.max(best, any - rahao);
    if (l > 0) best = Math.max(best, leave[l - 1] - next);
    if (l > 1) best = Math.max(best, leave[l - 2] - skip);
    if (l + 1 < lines) best = Math.max(best, leave[l + 1] - prev);
    const again = leave[l] - same;
    this.enter = Math.max(best, again);
    this.enterTag = again >= best ? this.leaveTag[l] : 0; // sung again: its letters still count
  }

  // Simran during pangti `l`, word after word. Returns the best score at the end of a word.
  singSimran(l) {
    const { letter, wordStart, wordEnd, direct } = this.simran;
    const h = this.inSimran[l];
    let start = this.held[l] - COSTS.enterPhrase;
    let out = NEVER;
    for (let s = 0; s < h.length; s += 1) if (wordEnd[s]) start = Math.max(start, h[s]);
    // From the end: a step is reached from the ones before it as they were in the last frame.
    for (let s = h.length - 1; s >= 0; s -= 1) {
      let v = h[s];
      if (s > 0) v = Math.max(v, h[s - 1]);
      if (direct[s]) v = Math.max(v, h[s - 2]);
      if (wordStart[s]) v = Math.max(v, start);
      h[s] = v + this.cost[letter[s]];
      if (wordEnd[s]) out = Math.max(out, h[s]);
    }
    return out;
  }

  save() {
    return {
      at: this.at.slice(),
      tag: this.tag.slice(),
      held: this.held.slice(),
      heldTag: this.heldTag.slice(),
      inSimran: this.inSimran.map((h) => h.slice()),
      lastHeard: this.lastHeard,
    };
  }
}

module.exports = { SoundTracker };
