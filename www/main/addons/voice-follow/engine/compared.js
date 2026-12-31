// How Khalis Autopilot compares what it hears with a pangti, keeping the pangti exactly as the
// database gives it.
//
// A pangti is Satguru's Bani: it is never altered, not even in memory for a comparison. A
// Compared view keeps the text untouched and lists the positions of the characters a
// comparison looks at. Spaces, dandas, numbers and punctuation are skipped over while
// comparing (ignored); nothing is removed from the text and no shortened copy of it is made.
// Heard text (the speech model's output) is read through the same view.
//
// A view never skips or exchanges anything else: every letter and lagan matra of a pangti is part
// of every comparison (owner rule 2b). Leniency for the speech model belongs on the heard side.

/* eslint-disable max-classes-per-file */ // a view and its several-words form

// spaces, dandas, the | separator, ASCII and Gurmukhi numbers, punctuation
const IGNORED = /[\s।॥|0-9੦-੯.,;:!?-]/;
// the same set as a table over every UTF-16 unit, so a view is quick to make
const IGNORED_UNIT = new Uint8Array(0x10000);
for (let u = 0; u < 0x10000; u += 1) if (IGNORED.test(String.fromCharCode(u))) IGNORED_UNIT[u] = 1;
const isIgnored = (ch) => IGNORED.test(ch);

// Heard text only (the speech model's output, never a pangti), made ready for comparing: the
// same characters left out. A pangti is read through a Compared view instead,
// which skips them while comparing and leaves the pangti as the database gives it.
const HEARD_SKIP = /[\s।॥|0-9੦-੯.,;:!?-]+/g;
// satkar-ok: heard side only (speech model output), never a pangti
const heardForComparing = (s) => (s || '').replace(HEARD_SKIP, '');

// The words of a text, each exactly as written: the text is read in place, and a word is what stands
// between two characters that `between` says are not part of a word (spaces, dandas, numbers).
// Nothing is taken out of the text or put in its place, and no word is ever divided.
function wordsOf(text, between) {
  const t = text || '';
  const words = [];
  let from = -1; // where the word being read starts
  for (let i = 0; i <= t.length; i += 1) {
    if (i < t.length && !between(t[i])) {
      if (from < 0) from = i;
    } else if (from >= 0) {
      words.push(t.slice(from, i));
      from = -1;
    }
  }
  return words;
}

// Letters BaniDB writes with their nukta as one character. The speech model writes the same letter as
// two characters, the letter and then the nukta, and often does not hear the nukta. The pangti's letter
// is never taken apart or exchanged: the heard letter is the one looked up here, as the letter with a
// nukta it may stand for.
const NUKTA_LETTERS = [0x0a33, 0x0a36, 0x0a59, 0x0a5a, 0x0a5b, 0x0a5e];
const isNuktaLetter = (cp) => NUKTA_LETTERS.includes(cp);
// satkar-ok: heard side only (speech model output): how the model writes these letters
const heardSpelling = (s) => (s || '').normalize('NFD');
const HEARD_FOR = new Map(
  NUKTA_LETTERS.map((cp) => [heardSpelling(String.fromCodePoint(cp)).codePointAt(0), cp]),
);
// The letter with a nukta that this heard letter may stand for (-2: none).
const nuktaLetterHeard = (cp) => HEARD_FOR.get(cp) || -2;

class Compared {
  constructor(text) {
    const t = typeof text === 'string' ? text : '';
    this.text = t; // as given, never changed
    const at = [];
    for (let i = 0; i < t.length; ) {
      const cp = t.codePointAt(i);
      const w = cp > 0xffff ? 2 : 1;
      if (!(w === 1 && IGNORED_UNIT[cp])) at.push(i);
      i += w;
    }
    this.at = Int32Array.from(at); // where in `text` each compared character is
    this.length = at.length; // how many characters a comparison looks at
  }

  // The k-th compared character, as a code point.
  code(k) {
    const cp = this.text.codePointAt(this.at[k]);
    return cp;
  }
}

// Several texts (the words of a pangti, each untouched) read one after another as one
// comparison, without joining them into a new text.
class ComparedJoin extends Compared {
  constructor(views) {
    super('');
    const vs = views || [];
    const part = [];
    const at = [];
    vs.forEach((v, n) => {
      for (let k = 0; k < v.length; k += 1) {
        part.push(n);
        at.push(v.at[k]);
      }
    });
    this.texts = vs.map((v) => v.text);
    this.text = null; // several texts: see `texts`
    this.part = Int32Array.from(part); // which text each compared character is in
    this.at = Int32Array.from(at); // where in that text
    this.length = at.length;
  }

  code(k) {
    const cp = this.texts[this.part[k]].codePointAt(this.at[k]);
    return cp;
  }
}

// A view of `x` (a view is returned as it is).
const compared = (x, rules) => (x instanceof Compared ? x : new Compared(x, rules));

// Do two texts compare as the same (every compared character equal)?
function sameCompared(x, y) {
  const a = compared(x);
  const b = compared(y);
  if (a.length !== b.length) return false;
  for (let k = 0; k < a.length; k += 1) if (a.code(k) !== b.code(k)) return false;
  return true;
}

// Order of two views by their compared characters, as a string sort of what is compared would
// order them (by UTF-16 code units).
const units = (cp) => (cp > 0xffff ? String.fromCodePoint(cp) : cp);
function orderCompared(a, b) {
  const n = Math.min(a.length, b.length);
  for (let k = 0; k < n; k += 1) {
    const x = a.code(k);
    const y = b.code(k);
    if (x !== y) {
      const ux = units(x);
      const uy = units(y);
      if (typeof ux === 'number' && typeof uy === 'number') return ux - uy;
      const sx = typeof ux === 'number' ? String.fromCharCode(ux) : ux;
      const sy = typeof uy === 'number' ? String.fromCharCode(uy) : uy;
      return sx < sy ? -1 : 1;
    }
  }
  return a.length - b.length;
}

// A number for the compared characters of a view (equal views hash equal): lets a Map find
// views that compare the same without keeping any altered text as a key.
/* eslint-disable no-bitwise */ // FNV-1a hash
function hashCompared(v) {
  let h = 2166136261;
  for (let k = 0; k < v.length; k += 1) h = Math.imul(h ^ v.code(k), 16777619);
  return (h ^ v.length) >>> 0;
}
/* eslint-enable no-bitwise */

module.exports = {
  heardForComparing,
  heardSpelling,
  nuktaLetterHeard,
  isNuktaLetter,
  wordsOf,
  Compared,
  ComparedJoin,
  compared,
  sameCompared,
  orderCompared,
  hashCompared,
  isIgnored,
};
