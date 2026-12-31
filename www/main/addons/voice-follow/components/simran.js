// Waheguru Simran (no app state; unit-tested in simran.test.js): the sangat or the ragi repeating
// ਵਾਹਿਗੁਰੂ, which is not a pangti to follow. Used by the not-Gurbani slide in VoiceFollow.jsx.
// Only a long run of it counts: ਵਾਹਿਗੁਰੂ is also in Gurbani (the Bhatt Swaiye's refrain is
// ਵਾਹਿਗੁਰੂ ਵਾਹਿਗੁਰੂ ਵਾਹਿਗੁਰੂ ਵਾਹਿ ਜੀਉ), so VoiceFollow also needs nothing to fit the Shabad on screen.
/* eslint-disable no-param-reassign */ // s: the slide's own state, updated in place
const WAHEGURU = 'ਵਾਹਿਗੁਰੂ';
const SIMRAN_W = 10000; // what was heard over this window
const SIMRAN_MIN_HEARD = 5; // transcripts in the window before anything is judged
const SIMRAN_ON = 0.6; // this share of the transcripts have a Waheguru: Simran
const SIMRAN_OFF = 0.3; // under this share: not Simran
const SIMRAN_TRIG = 4000; // Simran this long: the slide goes up (about 10 s after it starts)
const SIMRAN_END = 10000; // stopped this long: Simran is over (a short Dhan Guru line is not)
const SIMRAN_NOW_W = 6000; // 'heard right now' (the lock gate): the last few seconds only

const ROW_GAP_MS = 3000; // no transcript for this long: the row of Waheguru is not one row any more

// satkar-ok: heard side only (speech model output), never a pangti
const heardLetters = (s) => (s || '').replace(/[\s।॥|0-9੦-੯.,;:!?-]+/g, '');
// Dandas, numbers, spaces and punctuation are skipped while comparing, never removed from the text:
// a word is read through the positions of its letters.
const IGNORED = /[\s।॥|0-9੦-੯.,;:!?-]/;
const letterAt = (w) => {
  const at = [];
  for (let i = 0; i < w.length; i += 1) if (!IGNORED.test(w[i])) at.push(i);
  return at;
};
const hasLetters = (w) => letterAt(String(w || '')).length > 0;

// Edit distance between the letters of a (at the positions in at) and b, small strings only.
function dist(a, at, b) {
  let prev = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= at.length; i += 1) {
    const cur = [i];
    for (let j = 1; j <= b.length; j += 1) {
      cur[j] = Math.min(
        prev[j] + 1,
        cur[j - 1] + 1,
        prev[j - 1] + (a[at[i - 1]] === b[j - 1] ? 0 : 1),
      );
    }
    prev = cur;
  }
  return prev[b.length];
}

// A heard word that is ਵਾਹਿਗੁਰੂ, allowing for the speech model losing a letter or a vowel sign.
const isWaheguru = (w) => {
  const a = String(w || '');
  const at = letterAt(a);
  return at.length >= 5 && at.length <= 11 && dist(a, at, WAHEGURU) <= 2;
};

// Of these heard words, how many are Waheguru (Waheguru heard as two words counts once).
function countSimran(words) {
  let hits = 0;
  let total = 0;
  for (let i = 0; i < words.length; i += 1) {
    total += 1;
    if (isWaheguru(words[i])) hits += 1;
    else if (
      i + 1 < words.length &&
      dist(words[i], letterAt(words[i]), 'ਵਾਹਿ') <= 1 && // only Waheguru heard as two words, never another word + ਗੁਰੂ
      isWaheguru(words[i] + words[i + 1])
    ) {
      hits += 1;
      i += 1;
    }
  }
  return { hits, total };
}

// The Fateh said aloud (ਵਾਹਿਗੁਰੂ ਜੀ ਕਾ ਖ਼ਾਲਸਾ, ਵਾਹਿਗੁਰੂ ਜੀ ਕੀ ਫ਼ਤਿਹ), allowing for the speech model
// losing a letter or a vowel sign: a Waheguru, then ਜੀ, then ਕਾ + a word in ਖ or ਕੀ + a word
// in ਫ/ਪ. In Gurbani only the headings say it (never sung or read as kirtan).
function fatehIn(text) {
  const w = String(text || '')
    .split(/\s+/)
    .map(heardLetters)
    .filter(Boolean);
  for (let i = 0; i + 3 < w.length; i += 1) {
    if (
      isWaheguru(w[i]) &&
      /^[ਜਚ]ੀ$/.test(w[i + 1]) &&
      ((/^ਕਾ?$/.test(w[i + 2]) && /^[ਖ\u0A59]/.test(w[i + 3])) ||
        (w[i + 2] === 'ਕੀ' && /^[ਫਪ\u0A5E]/.test(w[i + 3])))
    )
      return true;
  }
  return false;
}

// A call of the sangat: the Jaikara (ਬੋਲੇ ਸੋ ਨਿਹਾਲ, ਸਤਿ ਸ੍ਰੀ ਅਕਾਲ) or the Fateh, whole or only the part
// heard so far. No pangti in the database has the Jaikara, and only headings have the Fateh, so these
// words never say which pangti is sung. The single words (ਨਿਹਾਲ, ਅਕਾਲ, ਬੋਲੇ) are in many pangtis: only
// the whole phrase counts.
// satkar-ok: heard side only (model output): a letter or vowel sign the model lost, words run together
const CALLS_HEARD = [
  /ਵ\s*ਾ?\s*ਹ\s*[ਿੇ]?\s*ਗ\s*ੁ?\s*ਰ\s*ੂ?\s*[ਜਚ]\s*ੀ\s*ਕ/g, // ਵਾਹਿਗੁਰੂ ਜੀ ਕਾ / ਕੀ
  /[ਜਚ]\s*ੀ\s*ਕ\s*ਾ?\s*[ਖ\u0A59]\s*਼?\s*ਾ?\s*ਲ\s*ਸ\s*ਾ?/g, // ਜੀ ਕਾ ਖ਼ਾਲਸਾ
  /[ਜਚ]\s*ੀ\s*ਕ\s*ੀ\s*[ਫ\u0A5E]\s*਼?\s*ਤ\s*ਿ?\s*ਹ?\s*ਿ?/g, // ਜੀ ਕੀ ਫ਼ਤਿਹ
  /ਬ\s*[ੋੁ]\s*ਲ\s*੍?\s*ਹ?\s*[ੇੈੋਿੀ]*\s*(?:ਜ\s*ੀ|ਹ\s*ੀ)?\s*[ਸਛ]\s*[ੋੁਉ]?\s*ਰ?\s*ਨ\s*[ਿੀੇ]?\s*ਹ\s*ਾ?\s*ਲ\s*ੁ?/g, // ਬੋਲੇ ਸੋ ਨਿਹਾਲ
  /ਸ\s*ਤ\s*[ਿੁ]?\s*ਸ\s*(?:੍\s*ਰ|ਿ\s*ਰ|ਰ)\s*ੀ\s*[ਾਅਆ]?\s*ਕ\s*ਾ?\s*ਲ\s*ੁ?/g, // ਸਤਿ ਸ੍ਰੀ ਅਕਾਲ
];
// The second half of the Jaikara, or its first half without its first word: a call only this soon
// after the rest of it was heard (the pauses in a Jaikara are longer than one transcript).
const JAIKARA_PARTS_HEARD = [
  /ਸ\s*ੋ\s*ਨ\s*[ਿੀੇ]?\s*ਹ\s*ਾ?\s*ਲ\s*ੁ?/g, // ਸੋ ਨਿਹਾਲ
  /ਸ\s*(?:੍\s*ਰ|ਿ\s*ਰ|ਰ)\s*ੀ\s*[ਾਅਆ]\s*ਕ\s*ਾ?\s*ਲ\s*ੁ?/g, // ਸ੍ਰੀ ਅਕਾਲ
];
const BOLE_HEARD = /(?:^|\s)ਬ\s*ੋ\s*ਲ\s*[ੇੋ]\s*$/; // ਬੋਲੇ, nothing after it yet
const JAIKARA_PART_MS = 6000;
const CALL_KEEP_MS = 5000; // a call goes on being heard this long after its last transcript
const has1 = (res, text) => res.some((re) => text.search(re) >= 0);

// Does this heard text have a call? recent: a part of a Jaikara was heard just before.
const callIn = (text, recent = false) =>
  has1(CALLS_HEARD, String(text || '')) ||
  (recent && has1(JAIKARA_PARTS_HEARD, String(text || '')));

// The heard text with the call's own words left out: what else was heard. Heard text only.
const besideCall = (text) =>
  CALLS_HEARD.concat(JAIKARA_PARTS_HEARD).reduce(
    (t, re) => t.replace(re, ' '), // satkar-ok: heard side only (model output)
    String(text || ''),
  );

// A call heard now, or a moment ago.
const callNow = (s, now) => !!s.callAt && now - s.callAt <= CALL_KEEP_MS;

// A pangti that has the Fateh in it as written (the headings of the Dasam Bani, a Dohra): the one
// case where the call's words are Bani. Read in place, every letter and lagan matra as written.
const FATEH_WRITTEN = ['ਵਾਹਿਗੁਰੂਜੀਕੀ', 'ਵਾਹਿਗੁਰੂਜੀਕਾ', 'ਵਾਹਗੁਰੂਜੀਕੀ', 'ਜੀਕਾਖਾਲਸਾ']; // as the database writes it
function fatehLine(text) {
  const w = String(text || '');
  const at = letterAt(w);
  return FATEH_WRITTEN.some((t) => {
    for (let i = 0; i + t.length <= at.length; i += 1) {
      let k = 0;
      while (k < t.length && w[at[i + k]] === t[k]) k += 1;
      if (k === t.length) return true;
    }
    return false;
  });
}

// A pangti that is mostly ਵਾਹਿਗੁਰੂ (the Bhatt Swaiye's refrain): heard during Simran, it says
// nothing about which Shabad is being sung. Gurbani is compared exactly as written, every letter
// and lagan matra (only dandas, numbers and spaces are skipped); the speech-model leniency of
// isWaheguru is for heard words only.
const sameLetters = (w, target) => {
  const at = letterAt(w);
  return at.length === target.length && at.every((k, n) => w[k] === target[n]);
};
function waheguruLine(text) {
  const words = String(text || '')
    .split(/\s+/)
    .filter(hasLetters);
  let hits = 0;
  for (let i = 0; i < words.length; i += 1) {
    if (sameLetters(words[i], WAHEGURU)) hits += 1;
    else if (i + 1 < words.length && sameLetters(words[i] + words[i + 1], WAHEGURU)) {
      hits += 1; // ਵਾਹਿ ਗੁਰੂ written as two words
      i += 1;
    }
  }
  return words.length > 0 && hits * 2 >= words.length;
}

// Does this pangti have ਵਾਹਿਗੁਰੂ in it, as written?
function hasWaheguru(text) {
  const words = String(text || '')
    .split(/\s+/)
    .filter(hasLetters);
  return words.some(
    (w, i) =>
      sameLetters(w, WAHEGURU) || (i + 1 < words.length && sameLetters(w + words[i + 1], WAHEGURU)), // written as two words
  );
}

// Is what was heard mostly Waheguru?
function mostlyWaheguru(text) {
  const words = String(text || '')
    .split(/\s+/)
    .filter(Boolean);
  const { hits, total } = countSimran(words);
  // satkar-ok: heard side only (model output): Waheguru the model wrote joined to the next one
  const joined = words.filter((w) => !isWaheguru(w) && w.includes(WAHEGURU)).length;
  return hits + joined > 0 && (hits + joined) * 2 >= total;
}

const createSimran = () => ({
  heard: [],
  lastAt: 0, // the last transcript with a Waheguru in it
  row: 0, // about how many Waheguru were heard one after another, up to now
  rowAt: 0, // the last transcript counted
  rowOther: false, // that transcript had something else in it
  rowNow: false, // that transcript was mostly Waheguru: nothing else is being sung yet
  onSince: null,
  offSince: null,
  on: false,
  fatehAt: 0,
  callAt: 0, // a Jaikara or Fateh last heard
  boleAt: 0, // ਬੋਲੇ last heard on its own: a Jaikara may be starting
});

// How many Waheguru in a row. Transcripts overlap (each is the last windowS seconds, twice a second),
// so each adds only its share for the time since the one before. A transcript with less than a third
// Waheguru is something else being sung: the count starts again. One short transcript (a word or two)
// without it is only a word the model lost between two Waheguru: it takes two of them.
function noteRow(s, now, text, hits, total, call, windowS) {
  const dt = now - s.rowAt;
  const other = hits * 3 < total;
  if (call || dt > ROW_GAP_MS || (other && (total >= 3 || s.rowOther))) s.row = 0;
  if (!call && hits > 0 && hits * 2 >= total) {
    s.row = Math.max(hits, s.row + (s.row ? (hits * dt) / (windowS * 1000) : 0));
  }
  s.rowOther = other;
  s.rowNow = !call && mostlyWaheguru(text);
  s.rowAt = now;
}

// A recognizer transcript (its last few seconds of audio). Words the model hears imperfectly
// and other words in between are common, so what counts is how many transcripts have a
// Waheguru, not how many of the words are.
function noteHeard(s, now, text, joined = false, windowS = 4) {
  const { hits, total } = countSimran(
    String(text || '')
      .split(/\s+/)
      .filter(Boolean),
  );
  // satkar-ok: heard side only (model output): Waheguru the model wrote joined to another heard word still counts as heard
  const has = hits > 0 || (joined && String(text || '').includes(WAHEGURU));
  const part = Math.max(s.callAt || 0, s.boleAt || 0);
  const call = callIn(text, part > 0 && now - part <= JAIKARA_PART_MS);
  if (call) s.callAt = now;
  else if (BOLE_HEARD.test(String(text || ''))) s.boleAt = now;
  s.heard.push({ t: now, has, call });
  if (has && !call) s.lastAt = now;
  noteRow(s, now, text, hits, total, call, windowS);
  if (fatehIn(text)) s.fatehAt = now;
  while (s.heard.length && now - s.heard[0].t > SIMRAN_W) s.heard.shift();
}

// Is Simran going on now: 'on', 'off' (clearly not), or null (unsure)?
function heardNow(s, now) {
  const w = s.heard.filter((x) => now - x.t <= SIMRAN_W);
  if (w.length < SIMRAN_MIN_HEARD) return 'off';
  const share = w.filter((x) => x.has && !x.call).length / w.length; // the Fateh is not Simran
  if (share >= SIMRAN_ON) return 'on';
  return share < SIMRAN_OFF ? 'off' : null;
}

// One step: 'start' (Simran for SIMRAN_TRIG), 'end' (stopped for SIMRAN_END), or null.
function simranStep(s, now) {
  const h = heardNow(s, now);
  if (h === 'on') {
    s.offSince = null;
    if (s.onSince == null) s.onSince = now;
    if (!s.on && now - s.onSince >= SIMRAN_TRIG) {
      s.on = true;
      return 'start';
    }
    return null;
  }
  s.onSince = null;
  if (h === 'off') {
    if (s.offSince == null) s.offSince = now;
    if (s.on && now - s.offSince >= SIMRAN_END) {
      s.on = false;
      return 'end';
    }
  }
  return null;
}

// A Simran whose slide the sevadaar took down (or picked a Shabad over) has ended: no Waheguru for
// SIMRAN_END. The slide can go up on the row alone, before s.on, and then simranStep never says 'end'.
function simranOver(s, now) {
  return !s.on && now - s.lastAt >= SIMRAN_END;
}

// The slide after a lock, while Simran goes on: true = not before this Simran is over (the sevadaar
// picked this Shabad, or had taken the slide down), 'lock' = Autopilot found the Shabad itself (the
// slide waits for it to be sung no more), false = no Simran.
function skipAtLock(s, now, skip, manual) {
  if ((manual || skip === true) && !simranOver(s, now)) return true;
  return s.on && 'lock';
}

// Simran heard right now (the last SIMRAN_NOW_W): no first Shabad is opened over it. Short, so a
// Shabad sung after the Simran is found within seconds.
function simranNow(s, now) {
  const w = s.heard.filter((x) => now - x.t <= SIMRAN_NOW_W);
  return w.length >= 6 && w.filter((x) => x.has).length / w.length >= SIMRAN_ON;
}

// Simran has clearly stopped: the last few seconds were heard (3+ transcripts, so a slow PC
// with few transcripts never ends it early) and almost none held a Waheguru.
// Simran still being heard (the slide goes up): most of the last few seconds have a Waheguru,
// so a few Waheguru words before a pause never put it up over the Shabad. Two transcripts are
// enough (a slow PC hears one every 2 s).
function simranHeard(s, now) {
  const w = s.heard.filter((x) => now - x.t <= SIMRAN_NOW_W);
  return w.length >= 2 && w.filter((x) => x.has).length / w.length >= SIMRAN_ON;
}

function simranGone(s, now) {
  const w = s.heard.filter((x) => now - x.t <= SIMRAN_NOW_W);
  return w.length >= 3 && w.filter((x) => x.has).length / w.length < SIMRAN_OFF;
}

module.exports = {
  isWaheguru,
  countSimran,
  fatehIn,
  callIn,
  besideCall,
  callNow,
  fatehLine,
  waheguruLine,
  hasWaheguru,
  mostlyWaheguru,
  simranOver,
  skipAtLock,
  createSimran,
  noteHeard,
  simranStep,
  simranNow,
  simranHeard,
  simranGone,
};
