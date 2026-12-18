/* eslint-disable no-restricted-syntax, no-continue, max-classes-per-file */ // a line-for-line port of the iPhone app's Swift: its loops are kept as they are so the two can be checked side by side
// PathTracker: the v6 paath follower, a port of the iPhone app's PathTracker.swift at the app's
// settings (letter-head chains off; the heads-as-blank text gate on).
//
// Acquisition, kirtan and simran stay with CtcTracker. Once it shows a verse and the reading rate
// says paath, a PathGraph takes over: one CTC chain over the lines around the current one in
// reading order (the corpus, or a compiled bani with its optional sections and headers), with only
// the jumps a reader makes. Asa di Vaar keeps a bookmark of the last vaar line heard; shabads sung
// in between form a linked set, and the vaar resumes once its next line is heard.
const T = require('./text');
const { Ring, isMelisma, FPS, BLANK, P: P3 } = require('./ctc-tracker');

const P = {
  seq: 0.5,
  restart: 3.0,
  back: 5.0,
  skip: 8.0,
  Mnext: 1.0,
  Mback: 4.0,
  Mskip: 6.0,
  Pnext: 2,
  Pfar: 6,
  rateWin: 20.0,
  rateIn: 2.0,
  rateOut: 1.4,
  lostWin: 10.0,
  lost: 1.0,
  ahead: 60,
  behind: 6,
  t3Over: 1.5,
  t3Near: 3,
  seqGap: 8.0,
  poolSeed: 120,
  droneSimranHops: 4,
  decay: 30.0,
  keepLinked: 3,
  hblank: 1.0,
  fitSeconds: 2.4,
  fitGate: 0.0,
  pgCollapseFrames: 12,
  regretFrames: 48,
};

const HEAD_SIZE = 47;
const HEAD_BLANK = 46;
const HBLANK_WINDOW = 100; // frames in the 8 s window the text is decoded from
const NEG = -1e9;
const HEADER_WORDS = ['ਮਹਲਾ', 'ਮਃ', 'ੴ', 'ਸਲੋਕ', 'ਪਉੜੀ', 'ਛੰਤ', 'ਘਰੁ', 'ਰਾਗੁ'];

// Sliding count of true flags.
class Flags {
  constructor(buf = [], head = 0, on = 0) {
    this.buf = buf;
    this.head = head;
    this.on = on;
  }

  get count() {
    return this.buf.length - this.head;
  }

  append(x) {
    this.buf.push(x);
    if (x) this.on += 1;
  }

  popFirst() {
    if (this.buf[this.head]) this.on -= 1;
    this.head += 1;
    if (this.head > 4096) {
      this.buf = this.buf.slice(this.head);
      this.head = 0;
    }
  }

  copy() {
    return new Flags(this.buf.slice(this.head), 0, this.on);
  }
}

const argmax = (x) => {
  let k = 0;
  for (let i = 1; i < x.length; i += 1) if (x[i] > x[k]) k = i;
  return k;
};
const range = (a, b) => {
  const out = [];
  for (let i = a; i < b; i += 1) out.push(i);
  return out;
};

// The fixed part of a PathGraph: CTC labels of reading-order ranks [lo, hi) and the reader's jumps.
class PathLayout {
  constructor(tr, lo, hi) {
    this.lo = lo;
    this.hi = hi;
    const o = tr.ord;
    const lab = [];
    const starts = [];
    const ws = [];
    const wl = [];
    const a2 = [];
    for (let r = lo; r < hi; r += 1) {
      const toks = tr.index.lines[o.lines[r]].tokens;
      const s = lab.length;
      starts.push(s);
      const seq = [BLANK];
      toks.forEach((t, j) => {
        if (j === 0 || tr.wordStart[t]) {
          ws.push(s + seq.length);
          wl.push(r - lo);
        }
        seq.push(t, BLANK);
      });
      seq.forEach((y, i) => a2.push(i >= 2 && y !== BLANK && seq[i - 2] !== y ? 1 : 0));
      for (const y of seq) lab.push(y);
    }
    const n = starts.length;
    const ends = range(0, n).map((j) => (j + 1 < n ? starts[j + 1] : lab.length));
    const a1 = new Uint8Array(lab.length).fill(1);
    for (const s of starts) a1[s] = 0;
    const js = [];
    const jd = [];
    for (let k = 0; k < n; k += 1) {
      let d = lo + k + 1;
      while (o.opt.has(d) || o.hdr.has(d)) d += 1;
      if (d > lo + k + 1 && d < hi) {
        js.push(k);
        jd.push(d - lo);
      }
    }
    const groups = new Map();
    const gorder = [];
    for (let k = 0; k < n; k += 1) {
      const g = o.sec.get(lo + k);
      if (g == null) continue;
      if (!groups.has(g)) {
        gorder.push(g);
        groups.set(g, []);
      }
      groups.get(g).push(k);
    }
    const secs = [];
    for (const g of gorder) {
      const ks = groups.get(g);
      const pre = ks[0] - 1;
      const post = ks[ks.length - 1] + 1;
      // headers next to a section can be read or left out
      const pres = pre >= 0 && !o.opt.has(lo + pre) ? [pre] : [];
      for (;;) {
        const x = pres[pres.length - 1];
        if (x == null || !o.hdr.has(lo + x) || !(x > 0) || o.opt.has(lo + x - 1)) break;
        pres.push(x - 1);
      }
      const posts = post < n ? [post] : [];
      for (;;) {
        const x = posts[posts.length - 1];
        if (x == null || !o.hdr.has(lo + x) || !(x + 1 < n)) break;
        posts.push(x + 1);
      }
      secs.push({ ks, pre: pres, post: posts });
    }
    const w2 = ends.map((e) => e - 2);
    const perLine = range(0, n).map(() => []);
    wl.forEach((k, x) => perLine[k].push(ws[x]));
    for (let k = 0; k < n; k += 1) if (perLine[k].length >= 2) [, w2[k]] = perLine[k];
    this.lab = Int32Array.from(lab);
    this.starts = starts;
    this.ends = ends;
    this.a1 = a1;
    this.a2 = Uint8Array.from(a2);
    this.jsrc = js;
    this.jdst = jd;
    this.secs = secs;
    this.hdk = range(0, n).filter((k) => o.hdr.has(lo + k));
    this.ws = ws;
    this.wl = wl;
    this.w2 = w2;
  }
}

// Online CTC Viterbi over a PathLayout (no filler state); v survives a window move.
class PathGraph {
  constructor(layout, old) {
    this.layout = layout;
    if (old === undefined) return; // copy() fills the rest
    const n = layout.lab.length;
    const nl = layout.starts.length;
    this.v = new Float64Array(n).fill(NEG);
    this.hist = new Ring();
    this.scratch(n, nl);
    if (old) {
      const a = Math.max(layout.lo, old.layout.lo);
      const z = Math.min(layout.hi, old.layout.hi);
      for (let r = a; r < z; r += 1) {
        const s = layout.starts[r - layout.lo];
        const os = old.layout.starts[r - old.layout.lo];
        const len = layout.ends[r - layout.lo] - s;
        for (let i = 0; i < len; i += 1) this.v[s + i] = old.v[os + i];
      }
      this.hist = old.hist.copy();
    }
  }

  scratch(n, nl) {
    this.b = new Float64Array(n);
    this.best = new Float64Array(nl);
    this.endBest = new Float64Array(nl);
    this.ent = new Float64Array(nl);
  }

  get lo() {
    return this.layout.lo;
  }

  get hi() {
    return this.layout.hi;
  }

  copy() {
    const g = new PathGraph(this.layout);
    g.v = this.v.slice();
    g.hist = this.hist.copy();
    g.scratch(this.v.length, this.layout.starts.length);
    return g;
  }

  seed(rank) {
    const k = rank - this.lo;
    for (let i = this.layout.starts[k]; i < this.layout.ends[k]; i += 1) this.v[i] = 0;
  }

  step(lp, fsub, H) {
    const g = this.layout;
    const { v, b, best, endBest, ent } = this;
    const n = v.length;
    const nl = g.starts.length;
    for (let i = 0; i < n; i += 1) {
      let x = v[i];
      if (i >= 1) {
        const y = g.a1[i] ? v[i - 1] : NEG;
        if (y > x) x = y;
      }
      if (i >= 2) {
        const y = g.a2[i] ? v[i - 2] : NEG;
        if (y > x) x = y;
      }
      b[i] = x;
    }
    for (let j = 0; j < nl; j += 1) {
      let m = -Infinity;
      for (let i = g.starts[j]; i < g.ends[j]; i += 1) if (v[i] > m) m = v[i];
      best[j] = m;
      endBest[j] = Math.max(v[g.ends[j] - 1], v[g.ends[j] - 2]);
      ent[j] = NEG;
    }
    for (let j = 0; j < nl; j += 1) {
      if (j >= 1) ent[j] = Math.max(ent[j], endBest[j - 1] - P.seq);
      if (j >= 2) ent[j] = Math.max(ent[j], endBest[j - 2] - P.skip);
      if (j >= 3) ent[j] = Math.max(ent[j], endBest[j - 3] - P.skip - 2.0);
    }
    for (let x = 0; x < g.jsrc.length; x += 1) {
      const d = g.jdst[x];
      ent[d] = Math.max(ent[d], endBest[g.jsrc[x]] - P.seq);
    }
    for (let k = 1; k <= 3; k += 1) {
      if (nl > k) {
        for (let j = 0; j < nl - k; j += 1)
          ent[j] = Math.max(ent[j], best[j + k] - P.back - (k - 1));
      }
    }
    if (g.hdk.length) {
      // a header is entered only from the line before it, in reading order
      for (const h of g.hdk) ent[h] = NEG;
      for (const h of g.hdk) if (h > 0) ent[h] = endBest[h - 1] - P.seq;
    }
    // the end of any optional section can lead into any other one
    let mlast = NEG;
    if (g.secs.length) mlast = Math.max(...g.secs.map((s) => endBest[s.ks[s.ks.length - 1]]));
    for (const s of g.secs) {
      let m = -Infinity;
      for (const k of s.ks) if (endBest[k] > m) m = endBest[k];
      let pm = NEG;
      if (s.pre.length) {
        pm = -Infinity;
        for (const k of s.pre) if (endBest[k] > pm) pm = endBest[k];
      }
      const val = Math.max(m, mlast, pm) - P.seq;
      for (const k of s.ks) ent[k] = Math.max(ent[k], val);
      for (const k of s.post) ent[k] = Math.max(ent[k], m - P.seq);
    }
    for (let j = 0; j < nl; j += 1) {
      const s = g.starts[j];
      b[s] = Math.max(b[s], ent[j]);
      b[s + 1] = Math.max(b[s + 1], ent[j]);
    }
    for (let x = 0; x < g.ws.length; x += 1) {
      const i = g.ws[x];
      b[i] = Math.max(b[i], best[g.wl[x]] - P.restart);
    }
    const fs = Math.fround(fsub);
    let top = -Infinity;
    for (let i = 0; i < n; i += 1) {
      const e = lp[g.lab[i]];
      const y = b[i] + (e > fs ? e : fs);
      b[i] = y;
      if (y > top) top = y;
    }
    for (let i = 0; i < n; i += 1) v[i] = b[i] - top;
    this.hist.append(top);
    if (this.hist.count > H) this.hist.popFirst();
  }

  scores() {
    const { starts, ends } = this.layout;
    return starts.map((s, j) => {
      let m = -Infinity;
      for (let i = s; i < ends[j]; i += 1) if (this.v[i] > m) m = this.v[i];
      return m;
    });
  }

  // The best state in line k (first on a tie).
  argmaxIn(k) {
    const { starts, ends } = this.layout;
    let i = starts[k];
    for (let x = starts[k]; x < ends[k]; x += 1) if (this.v[x] > this.v[i]) i = x;
    return i;
  }
}

const has = (s, m) => s.includes(m);

const order = (bani, lines, rank, opt = new Set(), hdr = new Set(), sec = new Map()) => ({
  bani,
  lines,
  rank,
  opt,
  hdr,
  sec,
});

class PathTracker {
  // t3: CtcTracker; pieces: the 512 SentencePiece pieces; baniTexts: [{ name, text }] in file-name order.
  constructor(t3, pieces, baniTexts) {
    this.t3 = t3;
    const { index } = t3;
    this.index = index;
    this.wordStart = pieces.map((p) => p.codePointAt(0) === 0x2581).concat([false]);
    this.H = Math.trunc(P.lostWin * FPS);
    this.N = Math.trunc(P.rateWin * FPS);
    const L = index.lines;
    const gl = [];
    index.shabadLines.forEach((ls) => {
      for (const li of ls) if (L[li].tokens.length) gl.push(li);
    });
    const gr = new Map();
    gl.forEach((li, r) => {
      if (!gr.has(li)) gr.set(li, r);
    });
    // corpus headers: the leading lines of a shabad that name its raag, author or form
    const hd = new Set();
    let prev = null;
    L.forEach((l, i) => {
      const leading = l.shabad !== prev || hd.has(i - 1);
      prev = l.shabad;
      if (leading && HEADER_WORDS.some((w) => has(l.text, w))) hd.add(i);
    });
    this.ghdr = hd;
    const last = new Map();
    const first = new Map();
    L.forEach((l, i) => {
      for (const v of l.verseIds) {
        last.set(v, i);
        if (l.tokens.length && !first.has(v)) first.set(v, i);
      }
    });
    this.lineOf = last;
    this.banis = baniTexts.map(({ name, text }) => {
      const seq = [];
      const rank = new Map();
      const op = new Set();
      const hdr = new Set();
      const rows = text.split(/\r?\n/).filter((x) => x);
      for (const row of rows.slice(1)) {
        const r = row.split('\t');
        const id = '0'.repeat(Math.max(0, 5 - r[0].length)) + r[0];
        const li = first.get(id);
        if (li == null || rank.has(li)) continue;
        rank.set(li, seq.length);
        seq.push(li);
        if (r.length > 1 && r[1] === 'optional') op.add(li);
        if (r.length > 1 && r[1] === 'header') hdr.add(li);
      }
      return { name, lines: seq, rank, opt: op, hdr };
    });
    const adv = this.banis.findIndex((b) => b.name.startsWith('asa_di_vaar'));
    this.adv = adv >= 0 ? adv : null;
    this.corpus = order(
      null,
      gl,
      gr,
      new Set(),
      new Set([...hd].filter((x) => gr.has(x)).map((x) => gr.get(x))),
    );
    this.baniOrders = this.banis.map((b, k) => {
      const opt = new Set([...b.opt].map((x) => b.rank.get(x)));
      const sec = new Map();
      for (const r of [...opt].sort((a, c) => a - c))
        sec.set(r, sec.has(r - 1) ? sec.get(r - 1) : r);
      return order(k, b.lines, b.rank, opt, new Set([...b.hdr].map((x) => b.rank.get(x))), sec);
    });
    // caches (pure functions of the index): shared by every copy
    this.shared = { layouts: new Map(), wordCache: new Map(), dupLines: new Map() };
    this.clearState();
  }

  get chant() {
    return this.pg == null ? this.t3.chant : null;
  }

  get decayed() {
    return P.decay > 0 && this.stale >= P.decay;
  }

  get isShowingSimran() {
    return (
      this.pg == null &&
      (this.t3.isShowingSimran ||
        this.decayed ||
        (this.shown == null && this.droneN >= P.droneSimranHops))
    );
  }

  get shownVerseId() {
    return this.shown;
  }

  // Assigning a different path graph restarts its collapse count (Swift didSet).
  setPg(g) {
    if (g !== this.pg) this.pgBelow = 0;
    this.pg = g;
  }

  clearState() {
    this.ord = order(null, this.corpus.lines, this.corpus.rank);
    this.rate = new Flags();
    this.prevAm = BLANK;
    this.null = new Ring();
    this.pg = null;
    this.pgBelow = 0;
    this.cur = null;
    this.shown = null;
    this.chal = null;
    this.lead = 0;
    this.lastVid = null;
    this.away = 0;
    this.anticipated = null;
    this.regretLead = 0;
    this.blocked = null;
    this.seq3 = [];
    this.seen3 = new Set();
    this.hist3 = [];
    this.sung = null;
    this.li3T = 0;
    this.li3Prev = null;
    this.droneN = 0;
    this.stale = 0;
    this.bm = null;
    this.bpg = null;
    this.bchal = null;
    this.blead = 0;
    this.bset = new Set();
    this.bleft = 0;
    this.hbWin = [];
  }

  reset() {
    this.t3.reset();
    this.clearState();
  }

  guide(shabadPos, verseId) {
    this.t3.guide(shabadPos, verseId);
    this.setPg(null);
    this.bpg = null;
    this.shown = verseId;
    this.lastVid = verseId;
  }

  // A deep copy of the whole tracker state, its search tracker included.
  copy() {
    const o = Object.create(PathTracker.prototype);
    Object.assign(o, this);
    o.t3 = this.t3.copy();
    o.rate = this.rate.copy();
    o.null = this.null.copy();
    const pgCopy = this.pg ? this.pg.copy() : null;
    o.pg = pgCopy;
    if (this.bpg === this.pg) o.bpg = pgCopy;
    else o.bpg = this.bpg ? this.bpg.copy() : null;
    o.seq3 = this.seq3.slice();
    o.seen3 = new Set(this.seen3);
    o.hist3 = this.hist3.slice();
    o.bset = new Set(this.bset);
    o.hbWin = this.hbWin.slice();
    return o;
  }

  // One hop: frames [count x vocab] (Float32Array), heads { base, first } ([count x 47] each),
  // the window text, t = end time in seconds. Returns display events.
  onHop(frames, count, vocab, text, t, heads) {
    return this.hop(frames, count, vocab, this.headsBlank(frames, count, vocab, text, heads), t);
  }

  // Main head emits a token where both letter heads say blank: those emissions count as noise.
  // When that is at least hblank of the emitting frames of the last 8 s, the text is blanked.
  headsBlank(frames, count, vocab, text, heads) {
    const am = (x, a, b) => {
      let k = a;
      for (let i = a; i < b; i += 1) if (x[i] > x[k]) k = i;
      return k - a;
    };
    for (let i = 0; i < count; i += 1) {
      const main = am(frames, i * vocab, (i + 1) * vocab) !== BLANK;
      const silent =
        am(heads.base, i * HEAD_SIZE, (i + 1) * HEAD_SIZE) === HEAD_BLANK &&
        am(heads.first, i * HEAD_SIZE, (i + 1) * HEAD_SIZE) === HEAD_BLANK;
      this.hbWin.push([main, main && silent]);
    }
    if (this.hbWin.length > HBLANK_WINDOW)
      this.hbWin = this.hbWin.slice(this.hbWin.length - HBLANK_WINDOW);
    let emitted = 0;
    let silent = 0;
    for (const [m, s] of this.hbWin) {
      if (m) emitted += 1;
      if (s) silent += 1;
    }
    return emitted > 0 && silent >= P.hblank * emitted ? '' : text;
  }

  hop(frames, count, vocab, text, t) {
    const prev = this.shown;
    let out = this.follow(frames, count, vocab, text, t);
    const { adv } = this;
    if (adv == null) return out;
    // a shabad sung inside the vaar can be repeated after its last line: no header shown ahead
    const e = out[out.length - 1];
    const pl = prev != null ? this.lineOf.get(prev) : undefined;
    const li = e ? this.lineOf.get(e.verseId) : undefined;
    if (
      e &&
      this.bm != null &&
      pl != null &&
      !this.banis[adv].rank.has(pl) &&
      li != null &&
      (this.ghdr.has(li) || this.banis.some((b) => b.hdr.has(li)))
    ) {
      out = [];
      this.shown = prev;
    }
    return this.vaarReturn(adv, frames, count, vocab, t, out, text);
  }

  // Decode collapsed to vowel drones (sung melisma the model can't transcribe).
  static isDrone(text) {
    const ws = T.splitWords(text);
    const mel = ws.filter(isMelisma).length;
    return mel >= 3 && mel * 3 >= ws.length * 2;
  }

  follow(frames, count, vocab, text, t) {
    const { index, t3 } = this;
    const drone = PathTracker.isDrone(text);
    this.droneN = drone ? this.droneN + 1 : 0;
    // a hop that can yield no evidence: the displayed verse is coasting; decay drops it
    if (this.pg == null && (drone || T.isBlank(text))) this.stale += count / FPS;
    else this.stale = 0;
    if (this.decayed) this.shown = null;
    const ev3 = t3.onHop(frames, count, vocab, text, t);
    const events = [];
    for (let i = 0; i < count; i += 1) {
      const lp = frames.subarray(i * vocab, (i + 1) * vocab);
      const [am, fl] = this.frameStats(lp);
      this.rate.append(am !== BLANK && am !== this.prevAm);
      this.prevAm = am;
      if (this.rate.count > this.N) this.rate.popFirst();
      this.null.append(fl);
      if (this.null.count > this.H) this.null.popFirst();
      if (this.pg) {
        this.pg.step(lp, fl - P3.Gsub, this.H);
        const ev = this.decide(t);
        if (ev) events.push(ev);
      }
    }
    if (this.pg && this.ord.bani == null && this.cur != null) {
      // paath began on a line outside every compiled bani: once on a bani line, follow that bani
      const li = this.ord.lines[this.cur];
      if (this.banis.some((b) => b.rank.has(li))) {
        const r = this.useOrder(li);
        if (r != null) this.start(r);
      }
    }
    const li3 = t3.shownLine;
    let r3 = null;
    if (li3 != null) {
      r3 = this.ord.rank.has(li3) ? this.ord.rank.get(li3) : this.rankOf(this.mapToOrder(li3));
    }
    if (
      ev3.length &&
      li3 != null &&
      (!this.seq3.length || this.seq3[this.seq3.length - 1][1] !== li3)
    ) {
      this.seq3 = this.seq3.concat([[t, li3]]).slice(-2);
      // kirtan: the singer came back to a line of the shabad (the sthaai) after another verse
      if (this.seen3.has(li3) && (this.pg == null || this.isSthaai(li3))) {
        const k = this.hist3.lastIndexOf(li3);
        if (k >= 0) {
          const sh = index.lines[li3].shabad;
          if (
            this.hist3
              .slice(k + 1)
              .some((x) => index.lines[x].shabad === sh && Math.abs(x - li3) > 1)
          ) {
            this.sung = sh;
            this.setPg(null);
          }
        }
      }
      this.seen3.add(li3);
      this.hist3.push(li3);
    }
    if (li3 !== this.li3Prev) {
      this.li3T = t;
      this.li3Prev = li3;
    }
    if (this.pg && P.t3Over > 0 && this.cur != null) {
      // safety net: the search tracker holding a line outside our order, or far from ours
      const c = this.cur;
      const { ord } = this;
      let far =
        li3 != null &&
        (r3 == null || Math.abs(r3 - c) > P.t3Near) &&
        !(r3 != null && ord.sec.has(r3) && ord.sec.get(r3) === ord.sec.get(c));
      if (far && r3 != null && ord.hdr.has(r3)) far = false;
      const holding = li3 != null && !far;
      this.away = holding ? 0 : Math.min(this.away + count / FPS, P.t3Over + 2);
      if (this.away >= P.t3Over && li3 != null && this.heardIn(li3, text)) {
        const r = this.useOrder(li3);
        if (r != null) {
          this.start(r);
          this.away = 0;
          events.push(this.event(this.ord.lines[r], t));
        }
      }
    }
    if (this.pg) {
      const g = this.pg;
      const deficit =
        (this.null.sumLast(this.null.count) - g.hist.sumLast(g.hist.count)) /
        Math.max(g.hist.count, 1);
      // quick collapse: recent frames stopped fitting the path
      if (this.recentFit(g) < 0) this.pgBelow += 1;
      else this.pgBelow = 0;
      if (
        (g.hist.count >= this.H && deficit > P.lost) ||
        (this.rate.count >= this.N && this.readingRate < P.rateOut && events.length) ||
        this.pgBelow >= P.pgCollapseFrames
      ) {
        this.setPg(null);
        this.pgBelow = 0;
      }
    }
    // seed the search pool with upcoming order shabads
    {
      const sids = [];
      const seen = new Set();
      if (this.cur != null && this.pg) {
        const c = this.cur;
        for (
          let r = c;
          r < this.ord.lines.length && sids.length < 4 && r <= c + P.poolSeed;
          r += 1
        ) {
          const s = index.lineShabad[this.ord.lines[r]];
          if (!seen.has(s)) {
            seen.add(s);
            sids.push(s);
          }
        }
      } else {
        const sl = this.shown != null ? this.lineOf.get(this.shown) : undefined;
        const r0 = sl != null ? this.corpus.rank.get(sl) : undefined;
        if (r0 != null) {
          for (
            let r = r0;
            r < this.corpus.lines.length && sids.length < 4 && r <= r0 + P.poolSeed;
            r += 1
          ) {
            const s = index.lineShabad[this.corpus.lines[r]];
            if (!seen.has(s)) {
              seen.add(s);
              sids.push(s);
            }
          }
        }
      }
      if (sids.length) t3.suggest(sids, t);
    }
    if (this.pg == null && li3 != null && this.banis.some((b) => b.rank.has(li3))) {
      const r = this.useOrder(li3);
      // a sung optional section is at its last line: the reader goes on with the next core line
      if (
        r != null &&
        this.ord.opt.has(r) &&
        r + 1 < this.ord.lines.length &&
        !this.ord.opt.has(r + 1) &&
        !index.shabadLines[index.lines[li3].shabad].includes(this.ord.lines[r + 1])
      ) {
        this.start(r);
        events.push(this.event(this.ord.lines[r], t));
      }
    }
    if (this.pg == null) {
      // paath: a fast reading rate and the last two lines shown one after the other, quickly
      const seqOK =
        P.seqGap <= 0 ||
        (this.seq3.length === 2 &&
          this.consec(this.seq3[0][1], this.seq3[1][1]) &&
          this.seq3[1][0] - this.seq3[0][0] <= P.seqGap &&
          this.seq3[1][1] === li3);
      let r = null;
      let started = false;
      if (li3 != null && (this.sung == null || index.lines[li3].shabad !== this.sung)) {
        r = this.useOrder(li3);
        if (
          r != null &&
          ev3.length &&
          this.rate.count >= this.N &&
          this.readingRate >= P.rateIn &&
          seqOK
        ) {
          this.sung = null;
          this.start(r);
          started = true;
        }
      }
      if (!started) {
        // degenerate decode: hold the current verse rather than flash an unconfirmed line
        if (drone) return [];
        const e = ev3[ev3.length - 1];
        if (e && this.farHeader(e.verseId)) return [];
        // show the copy in our order when the sung shabad is a duplicated text
        if (e) {
          const mli = this.mapToOrder(e.line);
          const vid = mli === e.line ? e.verseId : this.event(mli, t).verseId;
          if (vid !== this.shown) {
            this.shown = vid;
            return [
              { line: mli, verseId: vid, shabad: index.lines[mli].shabad, t, margin: e.margin },
            ];
          }
        }
        return [];
      }
    }
    if (drone) return [];
    const e = events[events.length - 1];
    if (e) {
      if (e.verseId === this.shown) return [];
      this.shown = e.verseId;
      return [e];
    }
    return [];
  }

  rankOf(li) {
    return this.ord.rank.has(li) ? this.ord.rank.get(li) : null;
  }

  // Asa di Vaar: after shabads sung in between, go back to the vaar once its next line is heard.
  vaarReturn(adv, frames, count, vocab, t, out, text) {
    const { index } = this;
    const vaar = this.banis[adv];
    const br = vaar.rank;
    for (const e of out) {
      const li = this.lineOf.get(e.verseId);
      if (li != null && br.has(li) && this.bleft > 0) {
        this.bleft -= 1;
        if (this.bleft === 0) this.bset = new Set();
      }
    }
    const li = this.shown != null ? this.lineOf.get(this.shown) : undefined;
    // the bookmark is the last vaar line whose words were heard
    if (li != null && br.has(li)) {
      const lw = this.lineWords(li);
      if (this.lastWords(text).some((w) => lw.has(w))) this.bm = br.get(li);
    }
    const mark = this.bm;
    if (mark == null || li == null || br.has(li)) {
      this.bpg = null;
      this.bchal = null;
      this.blead = 0;
      return out;
    }
    this.bset.add(index.lines[li].shabad);
    this.bleft = P.keepLinked;
    if (this.bpg == null) {
      // just left the vaar: follow the vaar from the bookmark in the background
      const keep = this.ord;
      this.setOrder(adv);
      this.bpg = this.build(mark);
      this.bpg.seed(mark);
      this.ord = keep;
    }
    const g = this.bpg;
    for (let i = 0; i < count; i += 1) {
      const lp = frames.subarray(i * vocab, (i + 1) * vocab);
      g.step(lp, this.frameStats(lp)[1] - P3.Gsub, this.H);
    }
    const ordLines = vaar.lines;
    // the vaar's next line: the header after the bookmark, or the line right after the header(s)
    const nxt = new Set();
    for (let r = mark + 1; r < ordLines.length; r += 1) {
      nxt.add(r);
      if (!vaar.hdr.has(ordLines[r]) && !this.ghdr.has(ordLines[r])) break;
    }
    const lb = g.scores();
    const rb = argmax(lb) + g.lo;
    const k = rb - g.lo;
    let heard =
      nxt.has(rb) &&
      g.argmaxIn(k) >= g.layout.w2[k] &&
      mark >= g.lo &&
      mark < g.hi &&
      lb[k] - lb[mark - g.lo] > P.Mnext;
    if (heard) {
      // the last two words heard are in no shabad sung since the vaar was left, and are the vaar line's
      const last = this.lastWords(text);
      const own = new Set();
      for (const sh of new Set([...this.bset, index.lines[li].shabad])) {
        for (const l2 of index.shabadLines[sh]) for (const w of this.lineWords(l2)) own.add(w);
      }
      const lw = this.lineWords(ordLines[rb]);
      heard = last.length === 2 && !last.some((w) => own.has(w)) && last.some((w) => lw.has(w));
    }
    if (!heard) {
      this.bchal = null;
      this.blead = 0;
      return out;
    }
    this.blead = this.bchal === rb ? this.blead + 1 : 1;
    this.bchal = rb;
    if (this.blead < P.Pnext) return out;
    this.setOrder(adv);
    this.setPg(g);
    this.cur = rb;
    this.chal = null;
    this.lead = 0;
    this.away = 0;
    this.sung = null;
    this.anticipated = null;
    this.bpg = null;
    this.bchal = null;
    this.blead = 0;
    this.bm = rb;
    this.bleft = P.keepLinked;
    const e = this.event(ordLines[rb], t);
    this.shown = e.verseId;
    return [e];
  }

  // The path graph's average per-frame margin over the filler path in the last fitSeconds.
  recentFit(g) {
    const n = Math.max(1, Math.min(Math.trunc(P.fitSeconds * FPS), g.hist.count, this.null.count));
    return (g.hist.sumLast(n) - this.null.sumLast(n)) / n;
  }

  decide(t) {
    const g = this.pg;
    const c = this.cur;
    if (!g || c == null) return null;
    if (this.recentFit(g) <= P.fitGate) return null;
    const { ord } = this;
    const lb = g.scores();
    const rb = argmax(lb) + g.lo;
    if (this.anticipated === c) {
      // The current line is an unconfirmed prediction. While the argmax sits on the line we came
      // from, count down, then take the prediction back.
      if (rb === c) {
        this.anticipated = null;
        this.regretLead = 0;
      } else if (rb === c - 1) {
        this.regretLead += 1;
        if (this.regretLead >= P.regretFrames) {
          this.cur = rb;
          this.chal = null;
          this.lead = 0;
          this.blocked = this.anticipated;
          this.anticipated = null;
          this.regretLead = 0;
          return this.event(ord.lines[rb], t);
        }
        return null;
      } else {
        this.anticipated = null;
        this.regretLead = 0;
      }
    }
    if (rb === c) {
      this.chal = null;
      this.lead = 0;
      const k = c - g.lo;
      const k1 = k + 1;
      if (
        this.anticipated !== c + 1 &&
        this.blocked !== c + 1 &&
        c + 1 < g.hi &&
        !(ord.opt.has(c + 1) || ord.opt.has(c)) &&
        k >= 0 &&
        k1 < lb.length &&
        g.argmaxIn(k) >= g.layout.ends[k] - 2
      ) {
        // the next line is shown at the end of the current line's last word
        this.cur = c + 1;
        this.anticipated = c + 1;
        if (c + 1 > g.hi - Math.trunc(P.ahead / 3)) this.setPg(this.build(c + 1, g));
        return this.event(ord.lines[c + 1], t);
      }
      return null;
    }
    let d = rb - c;
    if (d > 1 && range(c + 1, rb).every((x) => ord.hdr.has(x))) d = 1; // only headers in between
    if (ord.hdr.has(rb)) {
      // a header is shown only as the next line, once its first word is heard
      const k = rb - g.lo;
      if (d !== 1 || g.argmaxIn(k) < g.layout.w2[k]) return null;
    }
    let need = P.Mskip;
    let persist = P.Pfar;
    if (d === 1) {
      need = P.Mnext;
      persist = P.Pnext;
    } else if (d < 0) need = P.Mback;
    if (c < g.lo || c >= g.hi || lb[rb - g.lo] - lb[c - g.lo] > need) {
      this.lead = this.chal === rb ? this.lead + 1 : 1;
      this.chal = rb;
    } else {
      this.chal = null;
      this.lead = 0;
      return null;
    }
    if (this.lead < persist) return null;
    // a jump back or ahead needs the other tracker to hear that line too
    const li3 = this.t3.shownLine;
    if (d !== 1 && li3 != null && li3 !== ord.lines[rb]) return null;
    this.cur = rb;
    this.chal = null;
    this.lead = 0;
    this.anticipated = null;
    this.regretLead = 0;
    this.blocked = null;
    if (rb > g.hi - Math.trunc(P.ahead / 3) || rb < g.lo + 2) this.setPg(this.build(rb, g));
    return this.event(ord.lines[rb], t);
  }

  get readingRate() {
    return (this.rate.on / Math.max(this.rate.count, 1)) * FPS;
  }

  frameStats(lp) {
    let mx = lp[0];
    let am = 0;
    for (let k = 1; k < BLANK; k += 1) {
      if (lp[k] > mx) {
        mx = lp[k];
        am = k;
      }
    }
    if (lp[BLANK] > mx) am = BLANK;
    return [am, Math.max(lp[BLANK], mx - P3.G)];
  }

  start(r) {
    this.setPg(this.build(r));
    this.cur = r;
    this.chal = null;
    this.lead = 0;
    this.anticipated = null;
    this.regretLead = 0;
    this.pg.seed(r);
  }

  setOrder(b) {
    this.ord = b == null ? this.corpus : this.baniOrders[b];
  }

  // All line indices text-identical to li (including li itself).
  dupCands(li) {
    const cache = this.shared.dupLines;
    if (cache.has(li)) return cache.get(li);
    const { index } = this;
    const t = index.lines[li].text;
    const list = (index.textShabads.get(t) || [])
      .flatMap((s) => index.shabadLines[s])
      .filter((x) => index.lines[x].text === t);
    cache.set(li, list);
    return list;
  }

  // The text-identical line nearest our position in the active order.
  mapToOrder(li) {
    const cands = this.dupCands(li);
    if (cands.length <= 1) return li;
    const { ord } = this;
    let anchor = this.cur;
    if (anchor == null && this.shown != null) {
      const sl = this.lineOf.get(this.shown);
      if (sl != null && ord.rank.has(sl)) anchor = ord.rank.get(sl);
    }
    let best = null;
    for (const x of cands) {
      if (!ord.rank.has(x)) continue;
      if (best == null) best = x;
      else {
        const dx = Math.abs(ord.rank.get(x) - (anchor == null ? x : anchor));
        const db = Math.abs(ord.rank.get(best) - (anchor == null ? best : anchor));
        if (dx < db) best = x;
      }
    }
    return best == null ? li : best;
  }

  // Reading order for line li: the active bani if it has li, else a compiled bani with li, else the corpus.
  useOrder(li) {
    if (this.ord.bani == null || !this.ord.rank.has(li)) {
      const cs = this.dupCands(li);
      const b = this.banis.findIndex((bn) => cs.some((x) => bn.rank.has(x)));
      this.setOrder(b >= 0 ? b : null);
    }
    if (this.ord.rank.has(li)) return this.ord.rank.get(li);
    return this.rankOf(this.mapToOrder(li));
  }

  build(center, old = null) {
    const { ord } = this;
    const whole = ord.sec.size > 0; // a compiled bani with optional sections: the whole bani
    const lo = whole ? 0 : Math.max(0, center - P.behind);
    const hi = whole ? ord.lines.length : Math.min(ord.lines.length, center + P.ahead);
    let layout;
    if (whole && ord.bani != null) {
      layout = this.shared.layouts.get(ord.bani);
      if (!layout) {
        layout = new PathLayout(this, lo, hi);
        this.shared.layouts.set(ord.bani, layout);
      }
    } else layout = new PathLayout(this, lo, hi);
    return new PathGraph(layout, old);
  }

  consec(a, b) {
    const ra = this.corpus.rank.get(a);
    const rb = this.corpus.rank.get(b);
    if (ra != null && rb != null && rb - ra === 1) return true;
    for (const bn of this.banis) {
      if (bn.opt.has(a) && bn.opt.has(b)) {
        const x = bn.rank.get(a);
        const y = bn.rank.get(b);
        if (range(Math.min(x, y), Math.max(x, y) + 1).every((r) => bn.opt.has(bn.lines[r])))
          return true;
      }
    }
    for (const bn of this.banis) {
      const x = bn.rank.get(a);
      const y = bn.rank.get(b);
      if (x != null && y != null && y > x && range(x + 1, y).every((r) => bn.opt.has(bn.lines[r])))
        return true;
    }
    return false;
  }

  // A header found by the search tracker, not right after the line on screen.
  farHeader(vid) {
    const li = this.lineOf.get(vid);
    if (li == null || !this.ghdr.has(li) || this.shown == null) return false;
    const prev = this.lineOf.get(this.shown);
    if (prev == null) return false;
    if (li > prev && range(prev + 1, li).every((x) => this.ghdr.has(x))) return false;
    return !this.banis.some((bn) => {
      const rl = bn.rank.get(li);
      const rp = bn.rank.get(prev);
      if (rl == null || rp == null || !(rl > rp)) return false;
      return range(rp + 1, rl).every((r) => bn.hdr.has(bn.lines[r]) || this.ghdr.has(bn.lines[r]));
    });
  }

  isSthaai(li) {
    const L = this.index.lines;
    if (has(L[li].text, 'ਰਹਾਉ')) return true;
    return li + 1 < L.length && L[li + 1].shabad === L[li].shabad && has(L[li + 1].text, 'ਰਹਾਉ');
  }

  // One of the last two words heard is in line li or the line after it.
  heardIn(li, text) {
    const last = this.lastWords(text);
    return [li, li + 1].some((x) => {
      if (x >= this.index.lines.length) return false;
      const lw = this.lineWords(x);
      return last.some((w) => lw.has(w));
    });
  }

  lastWords(text) {
    return T.words(text, false).slice(-2);
  }

  lineWords(li) {
    const cache = this.shared.wordCache;
    let w = cache.get(li);
    if (!w) {
      w = new Set(T.words(this.index.lines[li].text, true));
      cache.set(li, w);
    }
    return w;
  }

  event(li, t) {
    const vids = this.index.lines[li].verseIds;
    let vid = vids[0];
    const ln = this.lastVid != null ? T.intOrNull(this.lastVid) : null;
    if (vids.length > 1 && ln != null)
      vid = vids.find((x) => (T.intOrNull(x) || 0) > ln) || vids[0];
    this.lastVid = vid;
    return { line: li, verseId: vid, shabad: this.index.lines[li].shabad, t, margin: 0 };
  }
}

module.exports = { PathTracker };
