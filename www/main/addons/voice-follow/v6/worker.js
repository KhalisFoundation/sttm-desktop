/* global BigInt, BigInt64Array */
/* eslint-disable no-restricted-syntax, no-continue */
// v6 Voice Autopilot engine, in its own Electron utility process: the model pass (onnxruntime-node
// runs on the calling thread) never holds up the STTM window or the Zipformer engine.
//
// The loop is the iPhone app's AsrEngine: every 0.48 s the model hears the last 8 s of 16 kHz
// audio; the window's greedy text and its log-probs go to the tracker (SettlingTracker over
// PathTracker over CtcTracker), and every new card goes back to the presenter.
//
// Messages in:  { type: 'start' } | { type: 'audio', pcm: Float32Array } | { type: 'stop' }
//               | { type: 'guide', shabadId, verseId } | { type: 'reset' }
// Messages out: { type: 'progress', value } | { type: 'ready', revision } | { type: 'error', message }
//               | { type: 'hop', audioT, ms, lag, text, heard, view } (view: the panel's, see viewOf)
//                 text: greedy, what the tracker and the Ardas / talk hold judge by;
//                 heard: beam search with the allowed-word list, what the panel shows. The hold must
//                 not get it: the list makes ordinary speech look like bani.
//               | { type: 'card', audioT, card } with card { shabadId, verseId } | { simran: true }
//               | { chant: text }
const fs = require('fs');
const os = require('os');
const path = require('path');
const { ensureV6 } = require('./model');
const { loadTracker } = require('./tracker');
const { RIGHT_CONTEXT, P } = require('./ctc-tracker');
const { beamText } = require('./beam');

const SR = 16000;
const SAMPLES_PER_FRAME = 1280; // 80 ms per CTC frame
const HOP = 7680; // 0.48 s
const WINDOW = 128000; // 8.0 s
const MIN_WINDOW = 16000; // 1 s of audio before the first window
const BLANK = 512;
const FRAGMENT_LOGIT = -0.08;

const port = process.parentPort;
const send = (msg) => port.postMessage(msg);
const userData = process.argv[2];

let session = null;
let tracker = null;
let index = null;
let pieces = null;
let words = null;
let ort = null;
let loading = null;
// audio
let ring = new Float32Array(WINDOW * 2);
let total = 0;
let lastEnd = -1;
let timer = null;
let busy = false;
let run = 0; // counts stops: a window still in the model when Stop comes is dropped

// Greedy CTC text (the app's Tokenizer.greedyDecode): argmax per frame, repeats collapsed, blanks
// dropped; a leading word whose mean argmax logit is below FRAGMENT_LOGIT is a fragment of a word
// cut by the window start and is dropped. Returns the text and the frame it starts on.
function greedy(lp, frames, vocab) {
  const toks = [];
  let previous = -1;
  for (let t = 0; t < frames; t += 1) {
    const o = t * vocab;
    let best = 0;
    let bestValue = lp[o];
    for (let k = 1; k < vocab; k += 1) {
      if (lp[o + k] > bestValue) {
        bestValue = lp[o + k];
        best = k;
      }
    }
    if (best !== previous && best !== BLANK && best < pieces.length && best !== 0) {
      toks.push([pieces[best], bestValue, t]);
    }
    previous = best;
  }
  let start = 0;
  let k = 0;
  while (k < toks.length && !(k > 0 && toks[k][0].startsWith('▁'))) k += 1;
  if (k > 0) {
    let sum = 0;
    for (let i = 0; i < k; i += 1) sum = Math.fround(sum + toks[i][1]);
    if (Math.fround(sum / k) < FRAGMENT_LOGIT) start = k;
  }
  const kept = toks.slice(start);
  const text = kept
    .map((x) => x[0])
    .join('')
    .replace(/▁/g, ' ')
    .trim();
  return { text, from: kept.length ? kept[0][2] : frames };
}

function cardOf(card) {
  if (card === 'simran') return { simran: true };
  if (!/^\d+$/.test(card)) return { chant: card };
  const li = tracker.settled.lineOf.get(card);
  return { verseId: Number(card), shabadId: Number(index.shabadIds[index.lines[li].shabad]) };
}

// What the panel shows while v6 drives, the same things the Zipformer panel shows: the line on screen
// and the next one, the shabad's percentage, a rival about to take over ("Changing to"), and the
// other shabads it hears with theirs (best first). Lines are Gurmukhi Unicode.
// As many other Shabads as the Zipformer panel lists.
const MAX_CANDS = 6;
const MIN_PCT = 0.01; // a row would read 0.0%
const SHARE_TEMP = P.MS0 / Math.log(19);
function viewOf() {
  const { shown } = tracker; // a verse id, 'simran', a chant card's text, or null
  const v = { card: null, line: null, next: null, atEnd: false, cands: [] };
  let onScreen = null;
  if (shown != null && !/^\d+$/.test(shown)) v.card = { slide: true };
  else if (shown != null) {
    const li = tracker.settled.lineOf.get(shown);
    if (li != null) {
      const L = index.lines[li];
      onScreen = L.shabad;
      v.card = { shabadId: Number(index.shabadIds[L.shabad]), verseId: Number(shown) };
      v.line = L.text;
      const order = index.shabadLines[L.shabad];
      const j = order.indexOf(li);
      if (j + 1 < order.length) {
        const n = index.lines[order[j + 1]];
        v.next = { text: n.text, verseId: Number(n.verseIds[0]) };
      } else v.atEnd = true;
    }
  }
  const { t3 } = tracker.view;
  // Each shabad's share: a softmax of the tracker's scores R over the shabads it hears, at a
  // temperature where the margin it needs to take up a shabad (MS0) is 95%. The filler path is
  // left out, so a pause in the singing does not drop the percentage.
  // The shabad on screen is the one the tracker is locked on (its first copy, as in the pool).
  const cur = v.line != null && t3.locked != null ? t3.graph(t3.locked) : null;
  // A rival building up to take over the shabad on screen: the "Changing to" card.
  const rival =
    cur && t3.challenger != null && t3.challenger !== t3.locked && t3.graph(t3.challenger);
  const heard = t3.pool.filter((g) => g.R - t3.Rnull > P.MS0);
  const scored = [...new Set([...heard, cur, rival].filter(Boolean))];
  let top = -Infinity;
  for (const g of t3.pool) top = Math.max(top, g.R);
  const w = (R) => Math.exp((R - top) / SHARE_TEMP);
  let z = 0;
  for (const g of scored) z += w(g.R);
  const share = (g) => Math.round((w(g.R) / z) * 1000) / 1000;
  const entry = (g) => {
    const lb = g.lineBest();
    let k = 0;
    for (let i = 1; i < lb.length; i += 1) if (lb[i] > lb[k]) k = i;
    const L = index.lines[g.lines[k]];
    return {
      shabadId: Number(index.shabadIds[L.shabad]),
      verseId: Number(L.verseIds[0]),
      line: L.text,
      pct: share(g),
    };
  };
  if (cur) v.pct = share(cur);
  if (rival) {
    v.change = { ...entry(rival), confirming: t3.leadFrames * 2 >= t3.SWf };
  }
  const seen = new Set([v.line, v.change && v.change.line].filter(Boolean));
  const pool = t3.pool
    .filter((g) => g.sid !== onScreen && g !== cur && g !== rival && heard.includes(g))
    .filter((g) => share(g) >= MIN_PCT)
    .sort((a, b) => b.R - a.R);
  for (const g of pool) {
    if (v.cands.length >= MAX_CANDS) break;
    const c = entry(g);
    if (seen.has(c.line)) continue;
    seen.add(c.line);
    v.cands.push(c);
  }
  return v;
}

function read(from, to) {
  const out = new Float32Array(to - from);
  for (let i = from; i < to; i += 1) out[i - from] = ring[i % ring.length];
  return out;
}

async function tick() {
  if (busy || !session) return;
  const end = Math.floor(total / SAMPLES_PER_FRAME) * SAMPLES_PER_FRAME;
  if (end <= lastEnd || end < MIN_WINDOW) return;
  busy = true;
  try {
    lastEnd = end;
    const thisRun = run;
    const start = Math.max(0, end - WINDOW);
    const audio = read(start, end);
    const t0 = Date.now();
    const out = await session.run({
      audio: new ort.Tensor('float32', audio, [1, audio.length]),
      audio_len: new ort.Tensor('int64', BigInt64Array.from([BigInt(audio.length)]), [1]),
    });
    if (thisRun !== run) return;
    const frames = Number(out.out_len.data[0]);
    const vocab = out.log_probs.dims[2];
    const lp = out.log_probs.data;
    const { text, from } = greedy(lp, frames, vocab);
    const startFrame = start / SAMPLES_PER_FRAME;
    const upto = startFrame + frames - RIGHT_CONTEXT;
    const card = tracker.hop(
      lp,
      { base: out.base_log_probs.data, first: out.first_log_probs.data },
      startFrame,
      frames,
      vocab,
      upto,
      text,
    );
    send({
      type: 'hop',
      audioT: end / SR,
      ms: Date.now() - t0,
      lag: (total - end) / SR,
      text,
      heard: beamText(lp, from, frames, vocab, pieces, words),
      view: viewOf(),
    });
    if (card != null) send({ type: 'card', audioT: end / SR, card: cardOf(card) });
  } catch (e) {
    send({ type: 'error', message: String((e && e.message) || e) });
  } finally {
    busy = false;
  }
}

function load() {
  if (!loading) {
    loading = (async () => {
      const files = await ensureV6(path.join(userData, 'voice-follow', 'v6'), (value) =>
        send({ type: 'progress', value }),
      );
      // eslint-disable-next-line global-require
      ort = require('onnxruntime-node');
      // The same thread rule as the Zipformer engine (engine/infer.js).
      const cores = os.cpus().length;
      session = await ort.InferenceSession.create(files.model, {
        intraOpNumThreads: cores >= 4 ? 4 : Math.max(1, Math.min(2, cores)),
        interOpNumThreads: 1,
        extra: { session: { 'session.intra_op.allow_spinning': '0' } },
      });
      words = new Set(fs.readFileSync(files.words, 'utf8').split('\n').filter(Boolean));
      ({ tracker, index, pieces } = loadTracker(files.tracker));
      return files.revision;
    })();
    loading.catch(() => {
      loading = null;
    });
  }
  return loading;
}

function stop() {
  run += 1;
  clearInterval(timer);
  timer = null;
  ring = new Float32Array(WINDOW * 2);
  total = 0;
  lastEnd = -1;
  if (tracker) tracker.reset();
}

port.on('message', async ({ data }) => {
  if (data.type === 'start') {
    stop();
    try {
      const revision = await load();
      send({ type: 'ready', revision });
      timer = setInterval(tick, (HOP / SR) * 1000);
    } catch (e) {
      send({ type: 'error', message: String((e && e.message) || e) });
    }
  } else if (data.type === 'audio') {
    const { pcm } = data;
    for (let i = 0; i < pcm.length; i += 1) ring[(total + i) % ring.length] = pcm[i];
    total += pcm.length;
  } else if (data.type === 'guide') {
    if (!tracker) return;
    const pos = index.shabadPos.get(Number(data.shabadId));
    if (pos != null) tracker.guide(pos, String(data.verseId).padStart(5, '0'));
  } else if (data.type === 'reset') {
    // A hold began (Ardas, katha): what follows is found afresh, as a cold start.
    if (tracker) tracker.reset();
  } else if (data.type === 'stop') {
    stop();
  }
});
