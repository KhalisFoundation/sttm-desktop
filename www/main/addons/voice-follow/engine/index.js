// Public entry point for the in-process voice-follow engine.
//
// Everything runs natively in the Electron renderer via onnxruntime-node — no
// Python sidecar, no websocket. On first use the ~184 MB int8 CTC model is
// downloaded from Hugging Face into userData (see model-manager); the tiny
// vocab/tokenizer ship in-repo. After that it is fully offline.
//
//   const engine = require('./engine');
//   await engine.ready(onProgress);              // ensures model, warms session
//   const rec = await engine.createRecognizer(); // blind auto-detect
//   const fol = await engine.createFollower(lines, opts); // track a shabad
//   const out = await fol.push(float32PcmChunk); // per audio chunk
const { Infer, heardForComparing } = require('./infer');
const { SP } = require('./sentencepiece');
const { Recognizer } = require('./recognizer');
const { Follower } = require('./follower');
const { FollowerV2, setEarlyChange } = require('./follower2');
const NITNEM = require('./assets/nitnem-lines');
const { partialRatio } = require('./fuzz');
const modelManager = require('./model-manager');
const pace = require('./pace');
const speechMusic = require('./speech-music');

let inferPromise = null; // shared session (load the model once)
let sp = null; // tokenizer is cheap + stateless, share it too
let loadedInfer = null; // the shared session once it is up (for perfStats)

// Ensure the model is present and the ONNX session is loaded. onProgress(0..1)
// is called during download only. Safe to call repeatedly — work happens once.
async function ready(onProgress) {
  if (!inferPromise) {
    inferPromise = (async () => {
      const modelPath = await modelManager.ensureModel(onProgress);
      loadedInfer = await Infer.create(modelPath);
      // ~1-2 s: pick the performance tier this computer can keep up with (see pace).
      await pace.selfTest(loadedInfer);
      return loadedInfer;
    })();
    // If loading fails, clear the cache so a later call can retry.
    inferPromise.catch(() => {
      inferPromise = null;
    });
  }
  if (!sp) sp = SP.load();
  return inferPromise;
}

function isReady() {
  return modelManager.isReady();
}

// The ONNX session is up (ready() has completed once): a Start pays no model load.
function isLoaded() {
  return !!loadedInfer;
}

// Model-pass timing since the last call (null until the session is loaded); see Infer.
function perfStats() {
  return loadedInfer ? loadedInfer.perfStats() : null;
}

async function createRecognizer(opts = {}) {
  const infer = await ready(opts.onProgress);
  return new Recognizer(infer, opts);
}

async function createFollower(lines, opts = {}) {
  const infer = await ready(opts.onProgress);
  if (!sp) sp = SP.load();
  return new Follower(infer, sp, lines, opts);
}

// Paath follower (Banis only): tracks the reader's position in the whole Bani, with a
// strong next-line prior, so fast reading never falls behind. lines carry
// { verseId, words, text } (text = the line's Unicode Gurmukhi, numerals intact).
// opts.baniId: the Bani being followed, left out of the "other Gurbani" it is checked
// against. Shabads (kirtan, Hukamnama) keep createFollower.
async function createPaathFollower(lines, opts = {}) {
  const infer = await ready(opts.onProgress);
  const background = Object.entries(NITNEM)
    .filter(([id]) => Number(id) !== Number(opts.baniId))
    .flatMap(([, l]) => l);
  return new FollowerV2(infer, lines, { background, ...opts });
}

module.exports = {
  ready,
  isReady,
  isLoaded,
  perfStats,
  createRecognizer,
  createFollower,
  createPaathFollower,
  // Early pangti change in read Paath (the sangat's choice in the Autopilot menu; 0 = off).
  setPaathEarly: setEarlyChange,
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
  modelPath: modelManager.modelPath,
  modelDir: modelManager.modelDir,
};
