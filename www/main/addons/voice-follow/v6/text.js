/* eslint-disable no-restricted-syntax, no-continue */ // a line-for-line port of the iPhone app's Swift: its loops are kept as they are so the two can be checked side by side
// Text rules of the v6 tracker, as the iPhone app (Sidak) applies them in Swift.
// Swift splits a String by Character (an extended grapheme cluster) and tests a Character
// by its first scalar; Unicode-scalar rules work on the NFD form. Both are kept exactly, so
// the port makes the same decisions as the app on the same model output.

const segmenter = new Intl.Segmenter('en', { granularity: 'grapheme' });
const WHITE = /^\p{White_Space}/u;
const PUNCT = /^\p{P}/u;

// Grapheme clusters of s.
const graphemes = (s) => Array.from(segmenter.segment(s), (x) => x.segment);

// Swift `s.split { $0.isWhitespace || $0.isPunctuation }` (empty pieces dropped).
function splitWords(s) {
  const out = [];
  let w = '';
  for (const g of graphemes(s)) {
    if (WHITE.test(g) || PUNCT.test(g)) {
      if (w) out.push(w);
      w = '';
    } else w += g;
  }
  if (w) out.push(w);
  return out;
}

// Swift `s.split(separator: " ")`: only a lone space Character separates.
function splitSpaces(s) {
  const out = [];
  let w = '';
  for (const g of graphemes(s)) {
    if (g === ' ') {
      if (w) out.push(w);
      w = '';
    } else w += g;
  }
  if (w) out.push(w);
  return out;
}

// Swift `s.trimmingCharacters(in: .whitespaces).isEmpty` (.whitespaces: tab and Zs).
const isBlank = (s) => /^[\t\p{Zs}]*$/u.test(s);

// Unicode scalars of the NFD form.
const nfdScalars = (s) => Array.from(s.normalize('NFD'), (c) => c.codePointAt(0));
const isWhiteScalar = (u) => WHITE.test(String.fromCodePoint(u));

// Gurmukhi vowel signs, nukta and other marks the consonant skeleton drops.
const MARKS = new Set(nfdScalars('ਾਿੀੁੂੇੈੋੌਂੱੰ੍ੑੵਃ਼'));

// Consonant skeleton (vowel signs, nukta and spaces removed after NFD), as a string of code points.
function skeleton(s) {
  let out = '';
  for (const u of nfdScalars(s))
    if (!MARKS.has(u) && !isWhiteScalar(u)) out += String.fromCodePoint(u);
  return out;
}

// Consonant 3-grams of a skeleton, as strings of three code points.
function grams(sk) {
  const q = Array.from(sk);
  const out = new Set();
  for (let k = 0; k + 2 < q.length; k += 1) out.add(q[k] + q[k + 1] + q[k + 2]);
  return out;
}

// Words as strings of scalars, split at whitespace (and at dandas and digits when `digits`).
function words(s, digits) {
  const out = [];
  let w = '';
  for (const ch of s) {
    const v = ch.codePointAt(0);
    const sep =
      isWhiteScalar(v) ||
      (digits &&
        (v === 0x964 || v === 0x965 || (v >= 0xa66 && v <= 0xa6f) || (v >= 0x30 && v <= 0x39)));
    if (sep) {
      if (w) out.push(w);
      w = '';
    } else w += ch;
  }
  if (w) out.push(w);
  return out;
}

// Swift Int(s) for a verse id: digits only, else null.
const intOrNull = (s) => (/^[+-]?\d+$/.test(s) ? parseInt(s, 10) : null);

module.exports = {
  splitWords,
  splitSpaces,
  isBlank,
  nfdScalars,
  MARKS,
  skeleton,
  grams,
  words,
  intOrNull,
};
