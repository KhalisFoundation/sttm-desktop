// When to warn a sevadaar that Khalis Autopilot is listening through the computer's own
// microphone (or a webcam, phone or Bluetooth headset) and not the mixer or a direct microphone.
//
// The warning is a red notice in the start card. It cannot be closed: it shows whenever such an
// input is picked. Only an answer that makes it untrue for that input stops it:
//   mixer : the sevadaar says the mixer is wired into this input
//   phone : an iPhone picked by hand in the microphone list
// Answers are kept per input name on this computer (localStorage). The input kind comes from
// its name (common/mic-check micKind), so it can be wrong: hence the "mixer" answer.
const KEY = 'vfMicAdvice';
const WARN_KINDS = ['laptop', 'webcam', 'phone', 'bluetooth'];
const CHOICES = ['mixer', 'phone'];

// The warning redraws when an answer is given.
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

// Saved answers of older versions ('later', 'cant') do not stop the warning.
const shouldWarn = (kind, label, storage = store()) => {
  if (!WARN_KINDS.includes(kind) || !label) return false;
  const saved = load(storage)[label];
  return !(saved && CHOICES.includes(saved.choice));
};

const choose = (label, choice, now = Date.now(), storage = store()) => {
  if (!label || !CHOICES.includes(choice)) return;
  try {
    const saved = load(storage);
    saved[label] = { choice, at: now };
    if (storage) storage.setItem(KEY, JSON.stringify(saved));
  } catch (_) {
    /* best effort: the warning simply shows again */
  }
  listeners.forEach((fn) => fn());
};

// True when this input was picked on purpose as a phone microphone.
const chosenAsPhone = (label, storage = store()) => {
  const saved = label ? load(storage)[label] : null;
  return !!saved && saved.choice === 'phone';
};

// micKind (common/mic-check) sorts inputs broadly. The warning needs to be sure, so it narrows two kinds:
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

module.exports = {
  KEY,
  WARN_KINDS,
  CHOICES,
  shouldWarn,
  choose,
  subscribe,
  reminderKind,
  chosenAsPhone,
};
