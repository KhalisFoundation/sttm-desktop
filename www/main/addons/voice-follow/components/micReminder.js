// When to remind a sevadaar that Voice Autopilot is listening through the computer's own
// microphone (or a webcam, phone or Bluetooth headset) and not the mixer or a direct microphone.
//
// The reminder is a red strip at the top of the Voice Autopilot start screen, once per app run.
// Its X opens the sound setup panel (what to plug in), where the sevadaar says why:
//   later : "I'll set it up later"         -> a small note for this run, the strip again next run
//   cant  : "I can't connect a mixer here" -> only the small note, asked again after 60 days
//   mixer : "This is already my mixer"     -> nothing more for this input
//   phone : chosen on purpose in "Use a phone as the microphone" (PhoneMic.jsx) -> no reminder;
//           a short placement tip shows under the picker instead
// Answers are kept per input name on this computer (localStorage). The input kind comes from
// its name (common/mic-check micKind), so it can be wrong: hence the "mixer" answer.
const KEY = 'vfMicAdvice';
const WARN_KINDS = ['laptop', 'webcam', 'phone', 'bluetooth'];
const CHOICES = ['later', 'cant', 'mixer', 'phone'];
const REASK_MS = 60 * 24 * 60 * 60 * 1000;

// Inputs whose strip was closed in this app run (it comes back on the next run).
const closedThisRun = new Set();
// The strip and the note are separate pieces of the panel: both redraw when an answer is given.
const listeners = new Set();
const subscribe = (fn) => {
  listeners.add(fn);
  return () => listeners.delete(fn);
};

const store = () => (typeof localStorage === 'undefined' ? null : localStorage);
const load = (storage = store()) => {
  try {
    const saved = JSON.parse((storage && storage.getItem(KEY)) || '{}');
    return saved && typeof saved === 'object' ? saved : {};
  } catch (_) {
    return {};
  }
};

// 'strip' (the red strip), 'note' (one quiet line under the picker) or 'none'.
const adviceFor = (kind, label, now = Date.now(), storage = store()) => {
  if (!WARN_KINDS.includes(kind) || !label) return 'none';
  const saved = load(storage)[label];
  if (saved && (saved.choice === 'mixer' || saved.choice === 'phone')) return 'none';
  if (saved && saved.choice === 'cant' && now - saved.at < REASK_MS) return 'note';
  return closedThisRun.has(label) ? 'note' : 'strip';
};

const choose = (label, choice, now = Date.now(), storage = store()) => {
  if (!label || !CHOICES.includes(choice)) return;
  closedThisRun.add(label);
  try {
    const saved = load(storage);
    saved[label] = { choice, at: now };
    if (storage) storage.setItem(KEY, JSON.stringify(saved));
  } catch (_) {
    /* best effort: the strip simply shows again */
  }
  listeners.forEach((fn) => fn());
};

const resetRun = () => closedThisRun.clear();

// True when this input was picked on purpose as a phone microphone.
const chosenAsPhone = (label, storage = store()) => {
  const saved = label ? load(storage)[label] : null;
  return !!saved && saved.choice === 'phone';
};

// micKind (common/mic-check) sorts inputs broadly. The red strip needs to be sure, so it narrows two kinds:
// - laptop: only names that say the microphone is built in. A desktop's sound card (Realtek) also
//   takes a cable from the mixer in its pink or line-in jack, so a plain "Microphone (Realtek ...)"
//   gets no reminder.
// - bluetooth: only names that say they are wireless, so a wired USB headset is not called Bluetooth.
const SURELY = {
  laptop: /built-?in|internal|macbook|microphone array/i,
  bluetooth: /airpods|bluetooth|hands-?free|buds|wh-?1000|\bhfp\b|bose|beats|jabra|soundcore/i,
};
const reminderKind = (kind, label) =>
  SURELY[kind] && !SURELY[kind].test(label || '') ? 'other' : kind;

// The end of the connection guide (Start): the mixer is never warned about again. Any other input is
// warned about again next run, unless it already has an answer (keep the laptop mic, for 60 days).
const chooseAtEnd = (kind, label, isMixer, now = Date.now(), storage = store()) => {
  if (isMixer) choose(label, 'mixer', now, storage);
  else if (adviceFor(kind, label, now, storage) === 'strip') choose(label, 'later', now, storage);
};

module.exports = {
  KEY,
  WARN_KINDS,
  CHOICES,
  REASK_MS,
  adviceFor,
  choose,
  chooseAtEnd,
  subscribe,
  resetRun,
  reminderKind,
  chosenAsPhone,
};
