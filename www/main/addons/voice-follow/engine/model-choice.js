// Which of the two bundled speech models this computer runs.
//
//   full    the pack in voice-follow/speech-pack: hears the last 10 s or 4 s again at every step
//   stream  the pack in voice-follow/speech-pack-stream: the same speech model exported for streaming; it
//           hears each second once (stream.js), so it needs a fraction of the work
//
// The Shabad and pangti rules are the same for both, and so are the letters they can write (speech-model.js
// refuses a stream pack whose tokenizer differs). A computer that keeps up runs the full model. The
// streaming one runs when
//   - the computer has less memory than the minimum (hwcheck.js),
//   - the timing of the full model when it loads says it cannot keep up (pace.js: more than 80% busy), or
//   - it fell behind the room for a good part of an earlier session (pace.js, noteBehind).
// The last two are remembered, so the next start goes straight to the streaming model; "Check this
// computer" times the full model again and can bring it back. The sevadaar can also choose:
// "Performance mode" in the Autopilot settings (Automatic, Full, Light = stream); a choice made there wins
// over all of the above. The model is never changed while listening.
// Developers: VF_SPEECH_PICK=full|stream pins it; with VF_SPEECH_MODEL that pack runs, always.
const os = require('os');
const speechModel = require('./speech-model');

const KEY = 'vfSpeechChoice';
const PICK_KEY = 'vfSpeechPick';
const PICKS = ['auto', 'full', 'stream'];
const MIN_RAM_GB = 7; // an 8 GB computer reports 7.3 or more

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
    const at = new Date().toISOString();
    localStorage.setItem(KEY, JSON.stringify({ why, about: about(), at, ...extra }));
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

function setPick(p) {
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
function known({ ramGb = os.totalmem() / 1024 ** 3, pick = pinned() } = {}) {
  if (!speechModel.stream() || pick === 'full') return null;
  if (pick === 'stream') return 'pinned';
  if (ramGb < MIN_RAM_GB) return 'memory';
  const s = saved();
  return s ? s.why : null;
}

let inUse = null; // the loaded model, once there is one
const use = (model) => {
  inUse = model;
  changed();
};
// The model that hears, or, before it is loaded, the one that will most likely.
const current = () => inUse || (known() ? speechModel.stream() : speechModel.active());

const loaded = () => inUse;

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
  onChange,
  MIN_RAM_GB,
};
