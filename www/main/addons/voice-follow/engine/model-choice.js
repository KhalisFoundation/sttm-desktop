// Which of the two speech models this computer runs. Both are downloaded, the one that runs first, so
// that changing between them is quick.
//
//   full    the pack in voice-follow/speech-pack: hears the last 10 s or 4 s again at every step
//   stream  the pack in voice-follow/speech-pack-stream: the same speech model exported for streaming; it
//           hears each second once (stream.js), so it needs a fraction of the work
//
// The Shabad and pangti rules are the same for both, and so are the letters they can write (speech-model.js
// refuses a stream pack whose tokenizer differs). A computer that keeps up runs the full model. The
// streaming one runs when
//   - the full model is too slow for it in all three timings when it loads (pace.js, FULL_MAX_MS), or
//   - it fell behind the room in an earlier session and never recovered (pace.js, noteBehind).
// Little memory alone is no reason (the full model takes about 600 MB, the streaming one 225): if it slows
// the computer down, the two rules above see it. The full model finds a Shabad sooner, so a computer must not end up on the streaming one by mistake:
// one a little too slow keeps the full model until a second start of the app agrees, only a far too slow
// one changes at its first start (FAR_TOO_SLOW_MS). Until two starts agree every start times the full model
// again. The streaming model is never for good: after a day the next start times the full model anew and
// goes back to it if it keeps up; only a computer that then falls behind again waits a week. "Check this computer"
// times the full model at once and can bring it back. The sevadaar can also choose:
// "Performance mode" in the Autopilot settings (Automatic, Full, Light = stream); a choice made there wins
// over all of the above, and it is the only thing that changes the model while listening (live-model.js).
// Developers: VF_SPEECH_PICK=full|stream pins it; with VF_SPEECH_MODEL that pack runs, always.
const os = require('os');
const speechModel = require('./speech-model');

const KEY = 'vfSpeechChoice';
const PICK_KEY = 'vfSpeechPick';
const PICKS = ['auto', 'full', 'stream'];
const STARTS_AGREE = 2;
const DAY_MS = 24 * 3600 * 1000;
// How long an answer holds before the full model is tried again. Falling behind shows only while listening,
// so a computer that did it twice waits longer.
const holdsMs = (s) => (s.why === 'behind' && s.starts > 1 ? 7 : 1) * DAY_MS;
const SAME_TROUBLE_MS = 30 * DAY_MS; // older than this, it counts as the first time again

// One id for this computer and these two models: a remembered answer counts for nothing else.
const about = () => {
  const cpus = os.cpus() || [];
  const stream = speechModel.stream();
  return [
    cpus[0] ? cpus[0].model.trim() : '',
    cpus.length,
    speechModel.active().name,
    stream ? stream.name : '',
  ].join('|');
};

function saved() {
  try {
    const s = JSON.parse(localStorage.getItem(KEY) || 'null');
    return s && s.about === about() ? s : null;
  } catch (_) {
    return null; // no storage (benchmarks in plain Node) or nothing readable
  }
}

function remember(why, extra = {}) {
  try {
    const before = saved();
    const again =
      before && before.why === why && Date.now() - Date.parse(before.at) < SAME_TROUBLE_MS;
    const starts = again ? (before.starts || 1) + 1 : 1;
    const at = new Date().toISOString();
    localStorage.setItem(KEY, JSON.stringify({ why, about: about(), at, starts, ...extra }));
  } catch (_) {
    /* the timing at the next start decides again */
  }
}

function forget() {
  try {
    localStorage.removeItem(KEY);
  } catch (_) {
    /* nothing was remembered */
  }
}

const listeners = new Set();
const changed = () => listeners.forEach((fn) => fn());
// Told when the sevadaar chooses a model and when another one is loaded. Returns the unsubscribe.
function onChange(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

// The choice in the Autopilot settings: 'auto' (this computer decides), 'full' or 'stream'.
function picked() {
  try {
    const p = localStorage.getItem(PICK_KEY);
    return PICKS.includes(p) ? p : 'auto';
  } catch (_) {
    return 'auto';
  }
}

let failed = null; // the chosen model that did not load, until somebody chooses again

function setPick(p) {
  if (p !== picked()) failed = null;
  try {
    localStorage.setItem(PICK_KEY, PICKS.includes(p) ? p : 'auto');
  } catch (_) {
    /* no storage: stays automatic */
  }
  changed();
}

// The model somebody chose, a developer or the sevadaar; null = automatic.
const pinned = () => process.env.VF_SPEECH_PICK || (picked() === 'auto' ? null : picked());

// Why the streaming model runs without timing the full one first; null = time it.
function known({ pick = pinned() } = {}) {
  if (!speechModel.stream() || pick === 'full') return null;
  if (pick === 'stream') return 'pinned';
  const s = saved();
  if (!s || !(Date.now() - Date.parse(s.at) < holdsMs(s))) return null;
  return s.why === 'slow' && s.starts < STARTS_AGREE ? null : s.why;
}

let inUse = null; // the loaded model, once there is one
const use = (model) => {
  inUse = model;
  changed();
};
// The model that hears, or, before it is loaded, the one that will most likely.
const current = () => inUse || (known() ? speechModel.stream() : speechModel.active());

const loaded = () => inUse;

const fail = (pick) => {
  failed = pick;
  changed();
};
const pickFailed = () => !!failed && failed === picked();

module.exports = {
  known,
  saved,
  remember,
  forget,
  use,
  current,
  loaded,
  picked,
  setPick,
  pinned,
  fail,
  pickFailed,
  onChange,
  STARTS_AGREE,
};
