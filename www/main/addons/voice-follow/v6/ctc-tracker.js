/* eslint-disable no-restricted-syntax, no-continue, max-classes-per-file */ // a line-for-line port of the iPhone app's Swift: its loops are kept as they are so the two can be checked side by side
// CtcTracker: the v6 search tracker, a port of the iPhone app's CtcTracker.swift at the app's
// settings (provisional8; letter-head chains off). Kirtan, acquisition and simran.
//
// Shabad level: candidate shabads come from consonant 3-gram search of each window's greedy text.
// Each candidate runs an online CTC Viterbi over a graph of all its lines; the shabad whose graph
// explains the last H seconds best is locked, and another takes over only after leading it by MS
// for SW seconds. Verse level: any line may follow any line, entering mid-line costs a little more,
// a filler state absorbs music and wrong words, and a new line is shown when it leads the shown
// line by M and every other line by M2.
const T = require('./text');

const FPS = 12.5;
const BLANK = 512;
const RIGHT_CONTEXT = 6; // frames kept back from the window edge (0.48 s of following audio)

const P = {
  G: 4.0,
  Gsub: 3.0,
  J: 6.0,
  Jmid: 3.0,
  M: 3.0,
  M2: 2.0,
  MS: 12.0,
  MS0: 8.0,
  SW: 4.0,
  H: 10.0,
  K: 12,
  add: 2,
  topn: 40,
  minGrams: 4,
  minAge: 4.0,
  dupFrac: 0.7,
  MSadj: 6.0,
  HC: 3.0,
  hdrGuard: 8.0,
  seqJ: 1.0,
  txt: 0.2,
  Mback: 2.0,
  RB: 6.0,
  rpN: 6,
  RW: 6.0,
  pend: 0.6,
  Mexp: 1.0,
  M2exp: 1.5,
  simranN: 5,
  backfillSeconds: 8,
  paathHold: 15.0,
  paathWindow: 2.0,
  fitSeconds: 2.4,
  fitGate: -1.0,
  collapseMargin: 8.0,
  collapseFrames: 12,
  rtSeconds: 2.0,
  rtMargin: 0.5,
  rtFrames: 12,
};

// FIFO of numbers (Swift Ring); sums run oldest to newest, as in the app.
class Ring {
  constructor(buf = [], head = 0) {
    this.buf = buf;
    this.head = head;
  }

  get count() {
    return this.buf.length - this.head;
  }

  values() {
    return this.buf.slice(this.head);
  }

  append(x) {
    this.buf.push(x);
  }

  sumLast(n) {
    let s = 0;
    for (let i = Math.max(this.head, this.buf.length - n); i < this.buf.length; i += 1)
      s += this.buf[i];
    return s;
  }

  popFirst() {
    const x = this.buf[this.head];
    this.head += 1;
    if (this.head > 4096) {
      this.buf = this.buf.slice(this.head);
      this.head = 0;
    }
    return x;
  }

  copy() {
    return new Ring(this.buf.slice(this.head), 0);
  }
}

// The verse index (ctc_lines.tsv): unique lines per shabad with their verse ids and SentencePiece
// ids, and a 3-gram index over consonant skeletons.
const LAST_SGGS_VERSE = 60403;
class CtcIndex {
  constructor(text) {
    const rows = [];
    for (const row of text.split('\n')) {
      if (!row) continue;
      const f = row.split('\t');
      if (f.length < 4) continue;
      rows.push({
        shabad: f[0],
        verseIds: f[1].split(',').filter((x) => x),
        tokens: Int32Array.from(
          f[2]
            .split(' ')
            .filter((x) => /^[+-]?\d+$/.test(x))
            .map(Number),
        ),
        text: f[3],
      });
    }
    // SGGS shabads in string order, then the other sources in verse order.
    const first = new Map();
    for (const r of rows) {
      const v = (r.verseIds.length && T.intOrNull(r.verseIds[0])) || 0;
      first.set(r.shabad, first.has(r.shabad) ? Math.min(first.get(r.shabad), v) : v);
    }
    this.shabadIds = [...first.keys()].sort((x, y) => {
      const a = first.get(x);
      const b = first.get(y);
      const ag = a <= LAST_SGGS_VERSE;
      const bg = b <= LAST_SGGS_VERSE;
      if (ag !== bg) return ag ? -1 : 1;
      if (!ag) return a - b;
      if (x === y) return 0;
      return x < y ? -1 : 1;
    });
    const pos = new Map(this.shabadIds.map((s, i) => [s, i]));
    this.shabadLines = this.shabadIds.map(() => []);
    this.lines = [];
    this.textShabads = new Map();
    this.post = new Map();
    rows.forEach((r, i) => {
      const s = pos.get(r.shabad);
      this.lines.push({ shabad: s, verseIds: r.verseIds, tokens: r.tokens, text: r.text });
      this.shabadLines[s].push(i);
      const ts = this.textShabads.get(r.text) || [];
      if (!ts.includes(s)) ts.push(s);
      this.textShabads.set(r.text, ts);
      for (const g of T.grams(T.skeleton(r.text))) {
        const p = this.post.get(g);
        if (p) p.push(i);
        else this.post.set(g, [i]);
      }
    });
    this.lineShabad = this.lines.map((l) => l.shabad);
    // STTM shabad id (a number) -> position in shabadIds.
    this.shabadPos = new Map(this.shabadIds.map((s, i) => [Number(s), i]));
  }
}

const WAHEGURU = Array.from(T.skeleton('ਵਾਹਿਗੁਰੂ'));
const VOWEL_LETTERS = new Set(T.nfdScalars('ਅਆਇਈਉਊਏਐਓਔ'));

// A token built only of independent vowels and vowel signs: a melisma artifact of sung elongation.
function isMelisma(w) {
  const s = T.nfdScalars(w);
  return s.length > 0 && s.every((u) => VOWEL_LETTERS.has(u) || T.MARKS.has(u));
}

// Skeletons within one edit (and at least three letters).
function near(q, w) {
  if (Math.abs(q.length - w.length) > 1 || q.length < 3) return false;
  const d = Array.from({ length: w.length + 1 }, (_, i) => i);
  for (let i = 0; i < q.length; i += 1) {
    let prev = d[0];
    d[0] = i + 1;
    for (let j = 0; j < w.length; j += 1) {
      const old = d[j + 1];
      d[j + 1] = Math.min(old + 1, d[j] + 1, prev + (q[i] !== w[j] ? 1 : 0));
      prev = old;
    }
  }
  return d[w.length] <= 1;
}

// ਵਾਹਿਗੁਰੂ or a one-letter ASR slip of it.
const isWaheguru = (word) => near(Array.from(T.skeleton(word)), WAHEGURU);

// Guru-name dhuna chants: a distinctive skeleton keys the card shown while the chant runs.
const CHANT_N = 3;
const CHANT_HOLD = 20;
const CHANTS = [
  ['ਨਾਨਕ', 1, 'ਧੰਨ ਧੰਨ ਸ੍ਰੀ ਗੁਰੂ ਨਾਨਕ ਦੇਵ ਸਾਹਿਬ ਜੀ'],
  ['ਅੰਗਦ', 1, 'ਧੰਨ ਸ੍ਰੀ ਗੁਰੂ ਅੰਗਦ ਦੇਵ ਸਾਹਿਬ ਜੀ'],
  ['ਅਮਰਦਾਸ', 1, 'ਧੰਨ ਸ੍ਰੀ ਗੁਰੂ ਅਮਰਦਾਸ ਸਾਹਿਬ ਜੀ'],
  ['ਰਾਮਦਾਸ', 1, 'ਧੰਨ ਸ੍ਰੀ ਗੁਰੂ ਰਾਮਦਾਸ ਸਾਹਿਬ ਜੀ'],
  ['ਅਰਜਨ', 1, 'ਧੰਨ ਸ੍ਰੀ ਗੁਰੂ ਅਰਜਨ ਦੇਵ ਸਾਹਿਬ ਜੀ'],
  ['ਹਰਿਗੋਬਿੰਦ', 1, 'ਧੰਨ ਸ੍ਰੀ ਗੁਰੂ ਹਰਿਗੋਬਿੰਦ ਸਾਹਿਬ ਜੀ'],
  ['ਹਰਿਰਾਇ', 1, 'ਧੰਨ ਸ੍ਰੀ ਗੁਰੂ ਹਰਿ ਰਾਇ ਸਾਹਿਬ ਜੀ'],
  ['ਹਰਿਕ੍ਰਿਸ਼ਨ', 1, 'ਧੰਨ ਸ੍ਰੀ ਗੁਰੂ ਹਰਿਕ੍ਰਿਸ਼ਨ ਸਾਹਿਬ ਜੀ'],
  ['ਬਹਾਦਰ', 1, 'ਧੰਨ ਸ੍ਰੀ ਗੁਰੂ ਤੇਗ ਬਹਾਦਰ ਸਾਹਿਬ ਜੀ'],
  ['ਗੋਬਿੰਦ', 1, 'ਧੰਨ ਸ੍ਰੀ ਗੁਰੂ ਗੋਬਿੰਦ ਸਿੰਘ ਸਾਹਿਬ ਜੀ'],
  ['ਗ੍ਰੰਥ', 1, 'ਸ੍ਰੀ ਗੁਰੂ ਗ੍ਰੰਥ ਸਾਹਿਬ ਜੀ'],
  ['ਮਤਿਦਾਸ', 2, 'ਧੰਨ ਭਾਈ ਮਤੀ ਦਾਸ ਜੀ'],
  ['ਸਤਿਦਾਸ', 2, 'ਧੰਨ ਭਾਈ ਸਤੀ ਦਾਸ ਜੀ'],
  ['ਦਿਆਲਾ', 1, 'ਧੰਨ ਭਾਈ ਦਿਆਲਾ ਜੀ'],
  ['ਤਾਰੂਸਿੰਘ', 2, 'ਧੰਨ ਭਾਈ ਤਾਰੂ ਸਿੰਘ ਜੀ'],
  ['ਫਤਹਿਸਿੰਘ', 2, 'ਧੰਨ ਬਾਬਾ ਫਤਹਿ ਸਿੰਘ ਜੀ'],
  ['ਜ਼ੋਰਾਵਰਸਿੰਘ', 2, 'ਧੰਨ ਬਾਬਾ ਜ਼ੋਰਾਵਰ ਸਿੰਘ ਜੀ'],
  ['ਅਜੀਤਸਿੰਘ', 2, 'ਧੰਨ ਬਾਬਾ ਅਜੀਤ ਸਿੰਘ ਜੀ'],
  ['ਜੁਝਾਰ', 1, 'ਧੰਨ ਭਾਈ ਜੁਝਾਰ ਸਿੰਘ ਜੀ'],
  ['ਗੁਜਰਕੌਰ', 2, 'ਧੰਨ ਧੰਨ ਮਾਤਾ ਗੁਜਰ ਕੌਰ ਜੀ'],
].map(([k, span, card]) => ({ key: Array.from(T.skeleton(k)), span, card }));

// The fixed part of a ShabadGraph (labels and moves), shared by every graph of that shabad.
class ShabadLayout {
  constructor(index, sid) {
    this.lines = index.shabadLines[sid].filter((li) => index.lines[li].tokens.length > 0);
    const lab = [];
    const a1 = [];
    const a2 = [];
    const pen = [];
    const starts = [];
    for (const li of this.lines) {
      const seq = [BLANK];
      for (const t of index.lines[li].tokens) seq.push(t, BLANK);
      starts.push(lab.length);
      seq.forEach((y, o) => {
        lab.push(y);
        a1.push(o >= 1 ? 1 : 0);
        a2.push(o >= 2 && y !== BLANK && seq[o - 2] !== y ? 1 : 0);
        // entry states: the line's first blank and first token
        let p = Infinity;
        if (o <= 1) p = P.J;
        else if (y !== BLANK) p = P.J + P.Jmid;
        pen.push(p);
      });
    }
    const ends = starts.map((_, j) => (j + 1 < starts.length ? starts[j + 1] : lab.length));
    // finishing a line makes the next line's start cheap to enter
    const src = [];
    const dst = [];
    for (let j = 0; j < starts.length - 1; j += 1) {
      for (const a of [ends[j] - 2, ends[j] - 1]) {
        for (const d of [starts[j + 1], starts[j + 1] + 1]) {
          src.push(a);
          dst.push(d);
        }
      }
    }
    this.lab = Int32Array.from(lab);
    this.a1 = Uint8Array.from(a1);
    this.a2 = Uint8Array.from(a2);
    this.pen = Float64Array.from(pen);
    this.starts = starts;
    this.ends = ends;
    this.src = src;
    this.dst = dst;
    this.rahao = new Set();
    this.lines.forEach((li, k) => {
      if (index.lines[li].text.includes('ਰਹਾਉ')) this.rahao.add(k);
    });
  }
}

// Online CTC Viterbi over every line of one shabad, plus a filler state.
class ShabadGraph {
  constructor(layout, sid, nullHist) {
    this.L = layout;
    this.sid = sid;
    this.lines = layout.lines;
    if (!nullHist) return; // copy() fills the rest
    const n = layout.lab.length;
    this.v = new Float64Array(n).fill(-1e9);
    this.b = new Float64Array(n);
    this.f = 0;
    this.hist = new Ring();
    this.R = 0;
    for (const x of nullHist) {
      this.hist.append(x);
      this.R += x;
    }
    this.age = 0;
  }

  copy() {
    const g = new ShabadGraph(this.L, this.sid, null);
    g.v = this.v.slice();
    g.b = new Float64Array(this.v.length);
    g.f = this.f;
    g.hist = this.hist.copy();
    g.R = this.R;
    g.age = this.age;
    return g;
  }

  // lp: one frame's log-probs (Float32Array view).
  step(lp, fl, fsub, H, advancesAge = true) {
    const { lab, a1, a2, pen, src, dst } = this.L;
    const n = lab.length;
    const prev = this.v;
    const nb = this.b;
    let m = this.f;
    for (let i = 0; i < n; i += 1) if (prev[i] > m) m = prev[i];
    const fs = Math.fround(fsub);
    let top = m + fl;
    for (let i = 0; i < n; i += 1) {
      let x = prev[i];
      if (a1[i] && prev[i - 1] > x) x = prev[i - 1];
      if (a2[i] && prev[i - 2] > x) x = prev[i - 2];
      const e = m - pen[i];
      if (e > x) x = e;
      nb[i] = x;
    }
    for (let k = 0; k < src.length; k += 1) {
      const c = prev[src[k]] - P.seqJ;
      if (c > nb[dst[k]]) nb[dst[k]] = c;
    }
    for (let i = 0; i < n; i += 1) {
      const e = lp[lab[i]];
      const y = nb[i] + (e > fs ? e : fs);
      nb[i] = y;
      if (y > top) top = y;
    }
    this.v = nb;
    this.b = prev;
    for (let i = 0; i < n; i += 1) nb[i] -= top;
    this.f = m + fl - top;
    this.hist.append(top);
    this.R += top;
    if (advancesAge) this.age += 1;
    if (this.hist.count > H) this.R -= this.hist.popFirst();
  }

  // How far through line k the best path in that line is (0 = first token, 1 = last).
  progress(k) {
    const { starts, ends } = this.L;
    let i = starts[k];
    for (let x = starts[k]; x < ends[k]; x += 1) if (this.v[x] > this.v[i]) i = x;
    return this.v[i] > -1e9 ? (i - starts[k]) / Math.max(ends[k] - starts[k] - 1, 1) : 0;
  }

  recentScore(n) {
    return this.hist.sumLast(n);
  }

  get histCount() {
    return this.hist.count;
  }

  // Lines likely to follow line k: the next line, a Rahao line, or the opening line.
  expected(k, lead) {
    if (lead === k) return false;
    return this.L.rahao.has(lead) || lead === k + 1 || lead === 0;
  }

  lineBest() {
    const { starts, ends } = this.L;
    return starts.map((s, j) => {
      let best = -Infinity;
      for (let i = s; i < ends[j]; i += 1) if (this.v[i] > best) best = this.v[i];
      return best;
    });
  }
}

// Line indices by score, highest first (lower index on a tie).
const sortedLineOrder = (lb) =>
  lb
    .map((_, i) => i)
    .sort((a, b) => {
      if (lb[a] === lb[b]) return a - b;
      return lb[a] > lb[b] ? -1 : 1;
    });

class CtcTracker {
  constructor(index) {
    this.index = index;
    this.Hf = Math.trunc(P.H * FPS);
    this.SWf = Math.trunc(P.SW * FPS);
    this.backfillLimit = Math.max(0, Math.min(this.Hf, Math.trunc(P.backfillSeconds * FPS)));
    this.paathN = Math.trunc(P.paathWindow * FPS);
    // caches (pure functions of the index): shared by every copy
    this.shared = {
      hits: new Int32Array(index.lines.length),
      firstCache: new Map(),
      layouts: new Map(),
      lineGrams: new Map(),
    };
    this.chantMiss = 0;
    this.sugT = new Map();
    this.reset();
  }

  reset() {
    this.resetVerseSearch();
    this.inSimran = false;
    this.isShowingSimran = false;
    this.chant = null;
  }

  resetVerseSearch() {
    this.pool = [];
    this.null = new Ring();
    this.Rnull = 0;
    this.recentFrames = [];
    this.recentEnd = null;
    this.locked = null;
    this.cur = null;
    this.lastVid = new Map();
    this.challenger = null;
    this.leadFrames = 0;
    this.collapseLead = 0;
    this.rtLead = 0;
    this.hdrGuard = [null, 0];
    this.shown = null;
    this.shownAt = new Map();
    this.rtop = [];
    this.pinned = new Set();
    this.win = new Set();
    this.paathLead = 0;
    this.tailShabad = null;
    this.tailAt = -1e9;
  }

  // A deep copy of the whole tracker state, so it can run ahead on provisional frames.
  copy() {
    const o = Object.create(CtcTracker.prototype);
    Object.assign(o, this);
    o.pool = this.pool.map((g) => g.copy());
    o.null = this.null.copy();
    o.recentFrames = this.recentFrames.slice();
    o.lastVid = new Map(this.lastVid);
    o.hdrGuard = this.hdrGuard.slice();
    o.shownAt = new Map(this.shownAt);
    o.rtop = this.rtop.slice();
    o.pinned = new Set(this.pinned);
    o.sugT = new Map(this.sugT);
    return o;
  }

  // The shown line of the locked shabad (index into index.lines), for PathTracker.
  get shownLine() {
    if (this.locked == null || this.cur == null || this.shown == null) return null;
    const g = this.graph(this.locked);
    return g ? g.lines[this.cur] : null;
  }

  // Lock onto the sevadaar's shabad and verse so the tracker follows line to line from there.
  guide(shabadPos, verseId) {
    this.inSimran = false;
    this.isShowingSimran = false;
    this.challenger = null;
    this.leadFrames = 0;
    this.hdrGuard = [null, 0];
    const sid = this.firstCopy(shabadPos);
    if (!this.index.shabadLines[sid].length) return;
    let g = this.graph(sid);
    if (!g) {
      g = this.makeGraph(sid, this.recentFrames);
      this.pool.push(g);
    }
    this.locked = sid;
    const c = g.lines.findIndex((li) => this.index.lines[li].verseIds.includes(verseId));
    this.cur = c >= 0 ? c : null;
    this.shown = verseId;
    this.lastVid.set(sid, verseId);
  }

  graph(s) {
    return this.pool.find((g) => g.sid === s) || null;
  }

  layout(sid) {
    let l = this.shared.layouts.get(sid);
    if (!l) {
      l = new ShabadLayout(this.index, sid);
      this.shared.layouts.set(sid, l);
    }
    return l;
  }

  // The chant card if the window's words repeat a guru name.
  chantIn(words) {
    const singles = words.map((w) => Array.from(T.skeleton(w)));
    const pairs = [];
    for (let i = 0; i + 1 < words.length; i += 1) pairs.push(singles[i].concat(singles[i + 1]));
    let best = null;
    for (const ch of CHANTS) {
      const n = (ch.span === 1 ? singles : pairs).filter((q) => near(q, ch.key)).length;
      if (n > (best ? best.n : 0)) best = { card: ch.card, n };
    }
    if (!best) return null;
    return best.n >= CHANT_N || (best.n >= 1 && this.chant === best.card) ? best.card : null;
  }

  // The window text to search with; null holds verse search (chant, simran).
  verseSearchText(text) {
    const words = T.splitWords(text);
    const edge = words.length ? Array.from(T.skeleton(words[words.length - 1])) : [];
    const partial =
      edge.length > 0 && edge.length < WAHEGURU.length && edge.every((c, i) => WAHEGURU[i] === c);
    const end = words.length - (partial ? 1 : 0);
    const c = this.chantIn(words.slice(0, end));
    if (c) {
      if (!this.inSimran) this.resetVerseSearch();
      this.chant = c;
      this.chantMiss = 0;
      return null;
    }
    this.chantMiss += 1;
    if (this.chant != null && this.chantMiss < CHANT_HOLD) return null;
    this.chant = null;
    let run = 0;
    let lastChantEnd = null;
    const discardRun = this.isShowingSimran ? 2 : P.simranN;
    for (let i = 0; i < end; i += 1) {
      if (isWaheguru(words[i])) run += 1;
      else {
        if (run >= discardRun) lastChantEnd = i;
        run = 0;
      }
    }
    if (run >= P.simranN) {
      if (!this.inSimran) this.resetVerseSearch();
      this.inSimran = true;
      this.isShowingSimran = true;
      return null;
    }
    if (run >= 2 || (run > 0 && run === end) || (partial && end === 0)) return null;
    if (this.isShowingSimran && end === 0) return null;
    if (this.inSimran && run > 0 && lastChantEnd == null) return null;
    this.inSimran = false;
    if (lastChantEnd != null) return words.slice(lastChantEnd, end).join(' ');
    if (this.isShowingSimran && isWaheguru(words[0])) return words.slice(1, end).join(' ');
    return text;
  }

  // One hop: frames [count x vocab] (Float32Array), the window text, t = end time in seconds.
  // Returns display events [{ line, verseId, shabad, t, margin }].
  onHop(frames, count, vocab, text, t) {
    if (
      this.backfillLimit > 0 &&
      this.recentEnd != null &&
      Math.abs((t - this.recentEnd) * FPS - count) > 0.5
    ) {
      this.recentFrames = [];
    }
    const query = this.verseSearchText(text);
    if (query == null) {
      this.recentFrames = [];
      this.recentEnd = null;
      return [];
    }
    this.win = T.grams(T.skeleton(query));
    // ਵਾਹਿਗੁਰੂ alone must not pull in ਵਾਹਿਗੁਰੂ-heavy Swaiye shabads
    const cands = this.candidates(
      T.grams(
        T.skeleton(
          T.splitSpaces(query)
            .filter((w) => !isWaheguru(w))
            .join(' '),
        ),
      ),
    );
    this.rtop.push([t, cands.slice(0, 2)]);
    while (this.rtop.length && this.rtop[0][0] < t - P.RW) this.rtop.shift();
    this.pinned = new Set();
    const l = this.locked;
    if (l != null && !this.rtop.some(([, c]) => c.includes(l))) {
      const cnt = new Map();
      for (const [, c] of this.rtop) for (const s of c) cnt.set(s, (cnt.get(s) || 0) + 1);
      for (const [s, n] of cnt) if (n >= P.rpN) this.pinned.add(s);
    }
    const adds = [...this.pinned].sort((a, b) => a - b).concat(cands.slice(0, P.add));
    for (const s of adds) {
      if (!this.graph(s) && this.index.shabadLines[s].length) {
        this.pool.push(this.makeGraph(s, this.recentFrames));
      }
    }
    const nb = this.neighbors();
    for (const s of nb) if (!this.graph(s)) this.pool.push(this.makeGraph(s, []));
    while (this.pool.length > P.K + nb.length) {
      const minAgeF = P.minAge * FPS;
      let old = [];
      this.pool.forEach((g, k) => {
        if (
          g.sid !== this.locked &&
          !nb.includes(g.sid) &&
          !this.pinned.has(g.sid) &&
          g.age >= minAgeF
        )
          old.push(k);
      });
      if (!old.length) {
        old = [];
        this.pool.forEach((g, k) => {
          if (g.sid !== this.locked) old.push(k);
        });
      }
      let victim = old[0];
      for (const k of old) if (this.pool[k].R < this.pool[victim].R) victim = k;
      this.pool.splice(victim, 1);
    }
    let events = [];
    for (let i = 0; i < count; i += 1) {
      const lp = frames.subarray(i * vocab, (i + 1) * vocab);
      let mx = lp[0];
      for (let k = 1; k < BLANK; k += 1) if (lp[k] > mx) mx = lp[k];
      const fl = Math.max(lp[BLANK], mx - P.G);
      this.null.append(fl);
      this.Rnull += fl;
      if (this.null.count > this.Hf) this.Rnull -= this.null.popFirst();
      for (const g of this.pool) g.step(lp, fl, fl - P.Gsub, this.Hf);
      this.recentFrames.push({ values: lp.slice(), filler: fl });
      const ev = this.decide(t);
      if (ev) events.push(ev);
    }
    if (this.recentFrames.length > this.backfillLimit)
      this.recentFrames = this.recentFrames.slice(this.recentFrames.length - this.backfillLimit);
    this.recentEnd = t;
    if (events.length) {
      const last = events[events.length - 1];
      events = last.verseId === this.shown ? [] : [last];
    }
    if (events.length) {
      const e = events[0];
      this.shown = e.verseId;
      this.shownAt.set(`${e.shabad}:${this.cur == null ? -1 : this.cur}`, t);
      this.isShowingSimran = false;
      const g = this.graph(e.shabad);
      if (this.cur != null && g && this.cur >= g.lines.length - 2) {
        this.tailShabad = e.shabad;
        this.tailAt = t;
      }
    }
    return events;
  }

  // Order-tracker hint: upcoming shabads in reading order get pool graphs.
  suggest(rawShabads, t) {
    for (const raw of rawShabads) {
      const s = this.firstCopy(raw);
      const last = this.sugT.get(s);
      if (last != null && t - last < 20) continue;
      this.sugT.set(s, t);
      if (s !== this.locked && !this.graph(s) && this.index.shabadLines[s].length) {
        this.pool.push(this.makeGraph(s, this.recentFrames));
      }
    }
  }

  makeGraph(sid, history) {
    const filler = this.null.values();
    if (!history.length) return new ShabadGraph(this.layout(sid), sid, filler);
    // The cached frames already contributed to the null history: replace their filler scores
    // with the graph's scores.
    const g = new ShabadGraph(
      this.layout(sid),
      sid,
      filler.slice(0, Math.max(0, filler.length - history.length)),
    );
    for (const fr of history) g.step(fr.values, fr.filler, fr.filler - P.Gsub, this.Hf, false);
    return g;
  }

  neighbors() {
    const l = this.locked;
    if (l == null) return [];
    return [l - 1, l + 1].filter((s) => s >= 0 && s < this.index.shabadIds.length);
  }

  candidates(grams) {
    const { index } = this;
    const { hits } = this.shared;
    const posts = [];
    for (const g of grams) {
      const p = index.post.get(g);
      if (p) posts.push(p);
    }
    if (grams.size < P.minGrams || !posts.length) return [];
    const touched = [];
    for (const ps of posts) {
      for (const li of ps) {
        if (hits[li] === 0) touched.push(li);
        hits[li] += 1;
      }
    }
    const top = touched
      .slice()
      .sort((a, b) => (hits[a] !== hits[b] ? hits[b] - hits[a] : a - b))
      .slice(0, P.topn);
    const denom = grams.size;
    const sc = [];
    for (const li of top) {
      const s = this.firstCopy(index.lineShabad[li]);
      const v = hits[li] / denom;
      const k = sc.findIndex((x) => x[0] === s);
      if (k >= 0) sc[k][1] = Math.max(sc[k][1], v);
      else sc.push([s, v]);
    }
    for (const li of touched) hits[li] = 0;
    return sc
      .map((x, i) => [x, i])
      .sort((a, b) => (a[0][1] !== b[0][1] ? b[0][1] - a[0][1] : a[1] - b[1]))
      .map((x) => x[0][0]);
  }

  // Earliest shabad (SGGS before other sources) sharing >= dupFrac of s's lines (s if none).
  firstCopy(s) {
    const cache = this.shared.firstCache;
    if (cache.has(s)) return cache.get(s);
    const { index } = this;
    const texts = index.shabadLines[s].map((li) => index.lines[li].text);
    const cnt = new Map();
    for (const t of texts)
      for (const o of index.textShabads.get(t) || []) cnt.set(o, (cnt.get(o) || 0) + 1);
    const need = P.dupFrac * Math.max(texts.length, 1);
    let f = null;
    for (const [o, n] of cnt) {
      if (n >= need && n >= P.dupFrac * index.shabadLines[o].length && (f == null || o < f)) f = o;
    }
    if (f == null) f = s;
    cache.set(s, f);
    return f;
  }

  recentFit(g) {
    const n = Math.max(1, Math.min(Math.trunc(P.fitSeconds * FPS), g.histCount, this.null.count));
    return (g.recentScore(n) - this.null.sumLast(n)) / n;
  }

  decide(t) {
    const { pool } = this;
    if (!pool.length) return null;
    let best = pool[0];
    for (let k = 1; k < pool.length; k += 1) {
      const g = pool[k];
      if (g.R > best.R || (g.R === best.R && g.sid < best.sid)) best = g;
    }
    // Paath: soon after the locked shabad's last lines, the next shabad in order takes over once
    // it explains the last couple of seconds better for ~1 s.
    let lg0 = null;
    let ng0 = null;
    if (this.locked != null && this.tailShabad === this.locked && t - this.tailAt < P.paathHold) {
      lg0 = this.graph(this.locked);
      ng0 = this.graph(this.locked + 1);
    }
    if (lg0 && ng0 && ng0.recentScore(this.paathN) - lg0.recentScore(this.paathN) > P.HC) {
      this.paathLead += 1;
      if (this.paathLead >= Math.max(1, Math.trunc(this.SWf / 4))) {
        const l = this.locked;
        this.hdrGuard = [l, t + P.hdrGuard];
        this.locked = l + 1;
        this.cur = null;
        this.challenger = null;
        this.leadFrames = 0;
        this.paathLead = 0;
        this.tailShabad = null;
      }
    } else {
      this.paathLead = 0;
    }
    const guarded = best.sid === this.hdrGuard[0] && t < this.hdrGuard[1];
    if (this.locked == null || this.shown == null) {
      // A shabad without a displayed line is still an acquisition hypothesis.
      let ref = this.Rnull;
      for (const g of pool) if (g.sid !== best.sid) ref = Math.max(ref, g.R);
      const last3 = this.rtop.slice(-3);
      const textLead =
        best.R - this.Rnull > 2 * P.MS0 &&
        best.R - ref > P.HC &&
        this.rtop.length >= 3 &&
        last3.every(([, c]) => c.length > 0 && c[0] === best.sid);
      if ((best.R - ref > P.MS0 || textLead) && this.locked !== best.sid) {
        this.locked = best.sid;
        this.cur = null;
        this.challenger = null;
        this.leadFrames = 0;
      }
    } else if (best.sid !== this.locked && !guarded && this.graph(this.locked)) {
      const lg = this.graph(this.locked);
      // A wrong lock keeps its R lead for a long time: collapse it when its recent score sits
      // below filler while the rival is clearly beating filler.
      this.collapseLead =
        this.recentFit(lg) < 0 && this.recentFit(best) > P.collapseMargin
          ? this.collapseLead + 1
          : 0;
      const margin =
        this.neighbors().includes(best.sid) || this.pinned.has(best.sid) ? P.MSadj : P.MS;
      if (best.R - lg.R > margin) {
        const same = best.sid === this.challenger;
        this.leadFrames = same ? this.leadFrames + 1 : 1;
        this.challenger = best.sid;
        if (this.leadFrames >= this.SWf) {
          this.locked = best.sid;
          this.cur = null;
          this.challenger = null;
          this.leadFrames = 0;
        }
      } else {
        this.challenger = null;
        this.leadFrames = 0;
      }
      if (this.collapseLead >= P.collapseFrames) {
        this.locked = best.sid;
        this.cur = null;
        this.challenger = null;
        this.leadFrames = 0;
        this.collapseLead = 0;
      }
    } else {
      this.challenger = null;
      this.leadFrames = 0;
      this.collapseLead = 0;
    }
    if (this.locked != null && this.graph(this.locked)) {
      // Recent-fit takeover: the graph explaining the last rtSeconds best takes the lock.
      const l = this.locked;
      const lg = this.graph(l);
      const rn = Math.max(
        1,
        Math.min(Math.trunc(P.rtSeconds * FPS), lg.histCount, this.null.count),
      );
      let rb = null;
      for (const g2 of pool) {
        if (g2.sid !== l && (rb == null || g2.recentScore(rn) > rb.recentScore(rn))) rb = g2;
      }
      if (rb && rb.recentScore(rn) - lg.recentScore(rn) > P.rtMargin * rn) {
        this.rtLead += 1;
        if (this.rtLead >= P.rtFrames) {
          this.locked = rb.sid;
          this.cur = null;
          this.challenger = null;
          this.leadFrames = 0;
          this.collapseLead = 0;
          this.rtLead = 0;
        }
      } else {
        this.rtLead = 0;
      }
    }
    const l = this.locked;
    if (l == null) return null;
    const g = this.graph(l);
    if (!g) return null;
    if (best.sid !== l && !guarded && best.R - g.R > P.HC) return null;
    const lb = g.lineBest();
    const order = sortedLineOrder(lb);
    let lead = order[0];
    let second = lb.length > 1 ? lb[order[1]] : -Infinity;
    // near the end of the shown line, the lines expected next need a smaller lead
    const { cur } = this;
    const exp = cur != null && g.expected(cur, lead) && g.progress(cur) >= P.pend;
    if (lb[lead] - second < (exp ? P.M2exp : P.M2)) {
      if (cur == null) return null;
      const nxt = cur + 1;
      if (nxt < lb.length && lb[lead] - lb[nxt] < P.M2) {
        second = lb[lead];
        lead = nxt;
      } else return null;
    }
    const { index } = this;
    if (
      lead === 0 &&
      cur != null &&
      cur >= lb.length - 2 &&
      index.lines[g.lines[0]].text.includes('ਮਹਲਾ')
    ) {
      // a header heard right after a shabad's last line opens the next shabad, not this one again
      const k = l + 1;
      const ng = k < index.shabadIds.length ? this.graph(k) : null;
      if (ng && index.lines[ng.lines[0]].text.includes('ਮਹਲਾ')) {
        this.hdrGuard = [l, t + P.hdrGuard];
        this.locked = k;
        this.cur = 0;
        this.challenger = null;
        this.leadFrames = 0;
        return this.event(ng, 0, t, lb[lead] - second);
      }
    }
    if (lead === cur) return null;
    let back = 0;
    if (!g.L.rahao.has(lead)) {
      const at = this.shownAt.get(`${l}:${lead}`);
      back = t - (at == null ? -1e9 : at) < P.RB ? P.Mback : 0;
    }
    if (cur != null && lb[lead] - lb[cur] < (exp ? P.Mexp : P.M) + back) return null;
    if (!this.textOK(g.lines[lead])) return null;
    if (this.recentFit(g) <= P.fitGate) return null;
    this.cur = lead;
    return this.event(g, lead, t, lb[lead] - second);
  }

  textOK(li) {
    let g = this.shared.lineGrams.get(li);
    if (!g) {
      g = T.grams(T.skeleton(this.index.lines[li].text));
      this.shared.lineGrams.set(li, g);
    }
    let inter = 0;
    for (const x of g) if (this.win.has(x)) inter += 1;
    return inter >= P.txt * Math.min(g.size, this.win.size === 0 ? 1 : this.win.size);
  }

  event(g, k, t, margin) {
    const li = g.lines[k];
    const vids = this.index.lines[li].verseIds;
    let vid = vids[0];
    const last = this.lastVid.get(g.sid);
    const ln = last != null ? T.intOrNull(last) : null;
    if (vids.length > 1 && ln != null) {
      vid = vids.find((x) => (T.intOrNull(x) || 0) > ln) || vids[0];
    }
    this.lastVid.set(g.sid, vid);
    return { line: li, verseId: vid, shabad: g.sid, t, margin };
  }
}

module.exports = { CtcTracker, CtcIndex, Ring, isMelisma, FPS, BLANK, RIGHT_CONTEXT, P };
