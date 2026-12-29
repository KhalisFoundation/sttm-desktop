// Shadow bus: the timelines of a shadow session, written as they happen.
//   human     - the sevadaar's own screen changes (the label), with the engine driving the screen
//            then, if any; an engine's changes are never in it (see source.js)
//   zipformer / sidak - what each model's harness shows or would show (slots.js): the panel's own
//            here, the A/B's other one from the second window (second/)
//   activity / events - loudness and words heard each second; pauses, sleep gaps, who drives
// The live score is score.js run on these same files every SAVE_S or longer, the exact code the
// offline benchmark runs. Nothing here touches the screen.
const fs = require('fs');
const path = require('path');
const { scoreDir, C } = require('./score');

const SAVE_S = 30;
// Scoring reads the whole session again, and the window waits for it, so it takes longer as the
// program goes on (0.3 s on a fast Mac after 17 hours, more on a slow computer). The next live
// score waits this many times as long as the last one took; the score at the end always runs.
const SAVE_REST = 1000;
const saveGap = (tookMs) => Math.max(SAVE_S, (tookMs * SAVE_REST) / 1000);

let S = null; // current session
// The model driving the screen ('zipformer', 'sidak', or null: the sevadaar), kept across sessions:
// Start often fires before the session it starts exists, so a session starts from this.
let driverNow = null;
let panelNow = 'zipformer'; // the model the panel's own harness runs (setPanel)
const sessionListeners = new Set();

const now = () => (S ? (Date.now() - S.t0) / 1000 : 0);
const writeLine = (name, obj) => {
  if (!S) return;
  const file = S.member && name === 'events.jsonl' ? `${S.member}-events.jsonl` : name;
  try {
    fs.appendFileSync(path.join(S.dir, file), `${JSON.stringify(obj)}\n`);
  } catch (_) {
    /* never disturb the sevadaar */
  }
};

function save() {
  if (!S || S.member) return;
  try {
    const r = scoreDir(S.dir);
    delete r.segments;
    fs.writeFileSync(
      path.join(S.dir, 'score.json'),
      JSON.stringify({ updatedAt: new Date().toISOString(), ...r }, null, 1),
    );
  } catch (_) {
    /* best effort */
  }
}

function flushActivity(upTo) {
  // One line per finished second: loudest level (RMS 0-1), most letters heard, and the
  // longest recognised text (offline review compares it with each shabad's words). With
  // recording off (a usage log only) the recognised text is never written: counts only.
  while (S.act.sec < upTo) {
    const line = {
      t: S.act.sec,
      level: Math.round(S.act.level * 1000) / 1000,
      letters: S.act.letters,
    };
    if (S.act.input) Object.assign(line, S.act.input);
    if (S.audio) line.text = S.act.text;
    writeLine('activity.jsonl', line);
    S.act = { sec: S.act.sec + 1, level: 0, letters: 0, text: '', input: S.act.input };
  }
}

function tick() {
  if (!S) return;
  const t = now();
  // The clock jumped: the computer slept (lid closed). Those seconds are not scored.
  if (t - S.lastTick > C.GAP_S) writeLine('events.jsonl', { t, type: 'gap', from: S.lastTick });
  S.lastTick = t;
  if (S.member) return; // the main window writes these
  flushActivity(Math.floor(t));
  if (t - S.lastSave >= saveGap(S.saveMs)) {
    S.lastSave = t;
    const started = performance.now();
    save();
    S.saveMs = performance.now() - started;
  }
}

// ---- API ------------------------------------------------------------------
// opts.audio false: recording is off and this session is a usage log only (no audio, no text).
// opts.member: the A/B's second window (second/), which adds its own timeline to the main window's
// session under this name, <member>.jsonl and <member>-events.jsonl, and writes nothing else.
function begin(dir, t0, opts = {}) {
  // eslint-disable-next-line no-use-before-define
  end();
  S = {
    dir,
    t0,
    audio: opts.audio !== false,
    member: opts.member || null,
    paused: false,
    lastSave: 0,
    saveMs: 0,
    lastTick: 0,
    act: { sec: 0, level: 0, letters: 0, text: '' },
    timer: setInterval(tick, 1000),
  };
  writeLine('events.jsonl', { t: 0, type: 'driver', driver: driverNow, at: 'session_start' });
  sessionListeners.forEach((f) => f());
}

function end() {
  if (!S) return;
  clearInterval(S.timer);
  tick();
  save();
  S = null;
  sessionListeners.forEach((f) => f());
}

// f() whenever a session begins or ends; returns the unsubscribe function.
function onSession(f) {
  sessionListeners.add(f);
  return () => sessionListeners.delete(f);
}

// The sevadaar changed the screen (full label: shabadId, verseId, bani, ceremony, slide).
// While an engine drives, this is a correction of that engine.
function human(label) {
  if (S && S.member) return;
  writeLine('human.jsonl', { t: now(), ...label, driver: driverNow });
}

// What an engine shows or would show changed (partial update: shabadId / verseId / bani / slide).
// Its latest full label is kept for the panel (lastOf).
const lastLabels = {};
function engine(name, update) {
  const next = { ...(lastLabels[name] || {}), ...update };
  if (update.shabadId != null) {
    next.slide = null;
    next.bani = null;
  }
  if (update.bani != null) {
    next.slide = null;
    next.shabadId = null;
  }
  lastLabels[name] = next;
  writeLine(`${name}.jsonl`, { t: now(), ...update });
}
const lastOf = (name) => lastLabels[name] || {};
// What this window's own harness (VoiceFollow) shows or would show.
const panelName = () => (S && S.member) || panelNow;
const panel = (update) => engine(panelName(), update);
// Which model that harness runs. Set before a session begins, never during one.
const setPanel = (name) => {
  panelNow = name;
};

// Microphone loudness (RMS 0-1), sampled several times a second by the collector.
function level(rms) {
  if (!S) return;
  if (rms > S.act.level) S.act.level = rms;
}

// What the models listen to this second and how loud it is (input/autoInput.js): the source, the gain
// on it, each input's loudness (dB) and the share of its last 5 s with cut-off tops. null: nothing
// listens just now.
function input(v) {
  if (!S) return;
  if (!v) {
    S.act.input = null;
    return;
  }
  const two = (x) => Math.round(x * 100) / 100;
  S.act.input = {
    source: v.source,
    gainDb: Math.round(v.gainDb * 10) / 10,
    lineDb: Math.round(v.lineDb),
    lineHot: two(v.hotShare),
  };
  if (v.mic) Object.assign(S.act.input, { micDb: Math.round(v.micDb), micHot: two(v.micHotShare) });
}

// Text of the latest recognised window ('' = nothing recognisable was heard).
function heard(text) {
  const letters = text.replace(/\s+/g, '').length;
  if (S && letters > S.act.letters) {
    S.act.letters = letters;
    S.act.text = text.trim();
  }
}

// A health or status event from the hidden Voice-Follow (vf_up / vf_down).
function note(obj) {
  // When the hidden Voice-Follow came up (it can recognise words from then on).
  writeLine('events.jsonl', { t: now(), ...obj });
}

// Who drives the screen from now on: 'zipformer', 'sidak', or null (the sevadaar).
function setDriver(d) {
  if (d === driverNow) return;
  driverNow = d;
  writeLine('events.jsonl', { t: now(), type: 'driver', driver: d });
}
const driver = () => driverNow;

function setPaused(paused) {
  if (!S || S.paused === paused) return;
  S.paused = paused;
  writeLine('events.jsonl', { t: now(), type: paused ? 'paused' : 'resumed' });
}

const active = () => !!S;
// Whether the running session records audio (false: a usage log only).
const audioOn = () => (S ? S.audio : true);
// When words were last heard (ms since epoch), or null.
const sessionDir = () => (S ? S.dir : null);

module.exports = {
  begin,
  audioOn,
  end,
  onSession,
  human,
  panel,
  panelName,
  setPanel,
  lastOf,
  level,
  input,
  heard,
  setPaused,
  setDriver,
  driver,
  note,
  active,
  sessionDir,
  saveGap,
};
