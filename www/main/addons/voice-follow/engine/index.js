// Public entry point for the in-process voice-follow engine.
//
// Everything runs natively in the Electron renderer via onnxruntime-node — no
// Python sidecar, no websocket. The speech model is downloaded once, at the first
// Start (see model-files and model-manager); after that everything is offline.
//
//   const engine = require('./engine');
//   await engine.ready();                        // ensures model, warms session
//   const rec = await engine.createRecognizer(); // blind auto-detect
//   const fol = await engine.createFollower(lines, opts); // track a shabad
//   const out = await fol.push(float32PcmChunk); // per audio chunk
const { Infer, heardForComparing } = require('./infer');
const { LiveModel } = require('./live-model');
const { SP } = require('./sentencepiece');
const { Recognizer } = require('./recognizer');
const { Follower } = require('./follower');
const { FollowerV2, setEarlyStop, setPaathSung } = require('./follower2');
const NITNEM = require('./assets/nitnem-lines');
const { partialRatio } = require('./fuzz');
const modelManager = require('./model-manager');
const pace = require('./pace');
const speechMusic = require('./speech-music');
const speechModel = require('./speech-model');
const choice = require('./model-choice');

let inferPromise = null; // the shared LiveModel (load the model once)
let sp = null; // tokenizer is cheap + stateless, share it too
let live = null; // the same once it is up

// Download the model's file if it is not here yet (model-manager.js), and load it.
async function load(model) {
  const file = await modelManager.ensureModel(model);
  try {
    return await Infer.create(file, model.vocab, model);
  } catch (e) {
    await modelManager.removeIfDamaged(model);
    throw e;
  }
}
const loadFull = () => load(speechModel.active());
const loadStream = () => load(speechModel.stream());

// The full model is too slow for this computer. Other programs only ever make a computer look slower, so
// the best of three timings, a little apart, is what counts (the app still opening, a virus scan).
const TIMINGS = 3;
const TIMING_GAP_MS = 1500;
async function tooSlow(infer) {
  let best = Infinity;
  for (let k = 0; k < TIMINGS; k += 1) {
    /* eslint-disable no-await-in-loop */
    if (k) {
      await new Promise((ok) => {
        setTimeout(ok, TIMING_GAP_MS);
      });
    }
    best = Math.min(best, await pace.timeModel(infer, 5, k ? 0 : 2));
    /* eslint-enable no-await-in-loop */
    if (pace.keepsUp(best)) return null;
  }
  return Math.round(best);
}

// The choice (model-choice.js, pinned) that the loaded model answers to.
let applied = null;

// Load the model this computer can run (model-choice.js).
async function loadModel() {
  applied = choice.pinned();
  let why = choice.known();
  if (why) {
    try {
      return await loadStream();
    } catch (e) {
      // eslint-disable-next-line no-console
      console.error(`[voice-follow] streaming speech model did not load: ${e.message}`);
      why = 'failed';
      if (applied) choice.fail(applied); // the menu says that this choice did not work
    }
  }
  const full = await loadFull();
  if (why || !speechModel.stream() || choice.pinned() === 'full') return full;
  try {
    const passMs = await tooSlow(full);
    const before = choice.saved();
    if (passMs == null) {
      // Having fallen behind stays on record: this timing cannot see it, and a second time counts more.
      if (before && before.why === 'slow') choice.forget();
      return full;
    }
    if (passMs <= pace.FAR_TOO_SLOW_MS && !(before && before.why === 'slow')) {
      choice.remember('slow', { passMs });
      return full; // a little too slow, seen once: a second start must agree
    }
    const light = await loadStream();
    choice.remember('slow', { passMs });
    await full.release();
    return light;
  } catch (e) {
    // The full model is loaded and works, only slower than wished.
    // eslint-disable-next-line no-console
    console.error(`[voice-follow] streaming speech model did not load: ${e.message}`);
    return full;
  }
}

// The model the engines hear through from now on: the first one, or another in its place.
// ifKeepsUp: it is timed first, and the model in use stays if this computer is too slow for it. Returns
// whether it took over.
async function useModel(infer, { ifKeepsUp = false } = {}) {
  const again = !!live;
  const take = async () => {
    const passMs = ifKeepsUp ? await pace.timeModel(infer, 5, 2) : null;
    if (ifKeepsUp && !pace.keepsUp(passMs)) return false;
    choice.use(infer.model);
    // ~1-2 s: pick the performance tier this computer can keep up with (see pace).
    // Timed just now: not again, the sangat is waiting.
    await pace.selfTest(infer, { again, passMs });
    return true;
  };
  if (again) {
    try {
      return await live.change(infer, take);
    } catch (e) {
      choice.use(live.model); // it stays
      throw e;
    }
  }
  live = new LiveModel(infer);
  return take();
}

// Checks and choices change the model one after another.
let turn = Promise.resolve();
const inTurn = (fn) => {
  const job = turn.then(fn);
  turn = job.catch(() => {});
  return job;
};

// Run fn with the model staying as it is: a choice made meanwhile waits (the check on this computer).
const withSameModel = (fn) => inTurn(fn);

async function recheck() {
  const now = await ready(); // eslint-disable-line no-use-before-define
  if (!speechModel.stream() || choice.pinned()) return now;
  const wasStream = !!now.model.stream;
  const work = (async () => {
    let other = null;
    try {
      const full = wasStream ? await loadFull() : now;
      const passMs = await tooSlow(full);
      if (passMs == null) {
        choice.forget();
        if (wasStream) other = full;
      } else {
        // Asked for by the sevadaar: this one answer is enough.
        choice.remember('slow', { passMs, starts: choice.STARTS_AGREE });
        if (wasStream) await full.release();
        else other = await loadStream();
      }
    } catch (_) {
      other = null; // the model in use stays
    }
    try {
      if (other) await useModel(other);
    } catch (e) {
      // The model in use stays, and the next Start finds it.
      // eslint-disable-next-line no-console
      console.error(`[voice-follow] the other speech model did not take over: ${e.message}`);
    }
    return now;
  })();
  inferPromise = work;
  return work;
}

// "Check this computer" while the streaming model runs: time the full model again and go back to it if
// this computer keeps up after all. While the full model runs: change to the streaming one if it does not.
// Only while not listening (the panel shows the check only then); a Start meanwhile waits for the answer.
const recheckModel = () => inTurn(recheck);

async function pickNow(listening) {
  if (!inferPromise || choice.pinned() === applied) return false;
  const now = await ready(); // eslint-disable-line no-use-before-define
  const pick = choice.pinned();
  if (pick === applied) return false;
  const stream = !!choice.known();
  const wasStream = !!now.model.stream;
  // Back to automatic, and nothing known about this computer: the full model has to be timed.
  const unknown = !pick && !stream;
  if (unknown && !listening()) {
    applied = pick;
    await recheck();
    return !!now.model.stream !== wasStream;
  }
  // Three careful timings would keep the sangat waiting. While listening the full model stays if it is
  // the one in use, and gets one timing if it is not; `applied` keeps the old choice unless that timing
  // is good, so the careful check follows when listening stops.
  if (!unknown) applied = pick;
  if (stream === wasStream) return false;
  try {
    const other = stream ? await loadStream() : await loadFull();
    const changed = await useModel(other, { ifKeepsUp: unknown });
    if (changed) applied = pick;
    return changed;
  } catch (e) {
    // eslint-disable-next-line no-console
    console.error(`[voice-follow] the chosen speech model did not load: ${e.message}`);
    choice.fail(pick);
    return false; // the model in use stays
  }
}

// The sevadaar chose another model in the settings: change to it, also while listening. The engines go on
// hearing through the old one while the new one loads; then their next windows wait until it is timed
// (useModel). Before the first load there is nothing to change: loadModel reads the choice. Returns
// whether the model changed.
const applyPick = ({ listening = () => false } = {}) => inTurn(() => pickNow(listening));

// The model this computer will start with.
const nextModel = () => (choice.known() ? speechModel.stream() : speechModel.active());

// Its file is on this computer: loading it needs no download.
function isReady() {
  return modelManager.isReady(nextModel());
}

// What is not here yet once Autopilot can run, in the background: the other speech model, and the
// classifier if the first Start could not get it. What fails is tried again when the app is next opened,
// and a model somebody changes to before that is downloaded then (ensureModel).
async function fetchRest() {
  await speechMusic.fetchFile().catch(() => {});
  await modelManager.fetchAll().catch(() => {});
}

// Ensure the model is present (downloaded at the first Start; the panel follows that with
// onDownload) and the ONNX session is loaded. The classifier is always needed, so the first Start
// downloads it at the same time and waits for both; if it cannot be had, Autopilot still starts.
// Safe to call repeatedly — work happens once.
async function ready() {
  if (!inferPromise) {
    inferPromise = (async () => {
      const classifier = isReady() ? null : speechMusic.fetchFile().catch(() => {});
      const model = await loadModel();
      await classifier;
      await useModel(model);
      fetchRest();
      return live;
    })();
    // If loading fails, clear the cache so a later call can retry.
    inferPromise.catch(() => {
      inferPromise = null;
    });
  }
  if (!sp) sp = SP.load();
  return inferPromise;
}

// What the first Start downloads in all, in MB. 0 = the next Start needs no download.
const downloadMb = () =>
  live || isReady() ? 0 : modelManager.downloadMb() + speechMusic.downloadMb();

// The large files as the download screen lists them: the two the first Start waits for (`waited`), then
// the other speech model, which follows in the background. Each: { key, waited, state, percent, mb, totalMb }.
function downloadFiles() {
  const first = nextModel();
  const light = speechModel.stream();
  const other = light && (first === light ? speechModel.active() : light);
  const row = (model, waited) => ({
    key: model === light ? 'light' : 'full',
    waited,
    ...modelManager.fileOf(model),
  });
  return [
    row(first, true),
    { key: 'classifier', waited: true, ...speechMusic.file() },
    ...(other ? [row(other, false)] : []),
  ];
}

// The ONNX session is up (ready() has completed once): a Start pays no model load.
function isLoaded() {
  return !!live;
}

// Model-pass timing since the last call (null until the session is loaded); see Infer.
function perfStats() {
  return live ? live.perfStats() : null;
}

// The microphone was opened again: a streaming model starts from silence.
function newAudio() {
  if (live) live.newAudio();
}

async function createRecognizer(opts = {}) {
  const infer = await ready();
  return new Recognizer(infer, opts);
}

async function createFollower(lines, opts = {}) {
  const infer = await ready();
  if (!sp) sp = SP.load();
  return new Follower(infer, sp, lines, opts);
}

// Paath follower (Banis only): tracks the reader's position in the whole Bani, with a
// strong next-line prior, so fast reading never falls behind. lines carry
// { verseId, words, text } (text = the line's Unicode Gurmukhi, numerals intact).
// opts.baniId: the Bani being followed, left out of the "other Gurbani" it is checked
// against. Shabads (kirtan, Hukamnama) keep createFollower.
async function createPaathFollower(lines, opts = {}) {
  const infer = await ready();
  const background = Object.entries(NITNEM)
    .filter(([id]) => Number(id) !== Number(opts.baniId))
    .flatMap(([, l]) => l);
  return new FollowerV2(infer, lines, { background, ...opts });
}

module.exports = {
  ready,
  isReady,
  isLoaded,
  downloadMb,
  downloading: modelManager.downloading,
  downloadFiles,
  onDownload: modelManager.onDownload,
  recheckModel,
  applyPick,
  withSameModel,
  perfStats,
  newAudio,
  createRecognizer,
  createFollower,
  createPaathFollower,
  // Early pangti change in read Paath (the slider in the Autopilot menu, stops 0-8; 0 = off).
  setPaathEarly: setEarlyStop,
  // ...and whether the Paath is sung as kirtan just now: then as with 0.
  setPaathSung,
  // Performance tiers (self-test, live stepping, tier for the session log).
  pace,
  // Speech or singing (optional YAMNet classifier; see speech-music).
  speechMusic,
  // Text helpers reused by the supervisor for acoustic switch-scoring:
  // `heardForComparing` readies HEARD text only (never a pangti), and
  // `partialRatio` is the follower's fuzzy matcher, which reads a pangti as the
  // database gives it (skipping spaces/dandas/numbers while comparing), so a
  // shabad scored here is comparable to the follower's own line confidences.
  heardForComparing,
  partialRatio,
  modelDir: modelManager.modelDir,
};
