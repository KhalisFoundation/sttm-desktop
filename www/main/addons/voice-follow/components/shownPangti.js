// The pangti shown in the Autopilot panel is the database's own text, word for word.
//
// The app's Gurmukhi font is ASCII-encoded and so is the database (Verse.Gurmukhi). The engine compares in
// Unicode. Turning that Unicode back into ASCII does not always give the database's text again (a sihari can
// end up on the neighbouring letter), so the database text is remembered when it is read and shown as it is.
const anvaad = require('anvaad-js');

const fromDatabase = new Map(); // Unicode reading -> the database's own text
const isUnicode = (text) => /[\u0a00-\u0a7f]/.test(text);

// The Unicode reading of a pangti from the database, for comparing. A pangti already read (some callers
// hold the reading, not the database text) is not remembered again.
function readPangti(gurmukhi) {
  const uni = anvaad.unicode(gurmukhi || '');
  if (uni && !isUnicode(gurmukhi)) fromDatabase.set(uni.trim(), gurmukhi);
  return uni;
}

// Text for the app's Gurmukhi font. A pangti read above: the database's own text. Anything else is what the
// model heard, which is not from the database and is converted.
function shownText(uni) {
  if (!uni) return '';
  const own = fromDatabase.get(uni.trim());
  return own === undefined ? anvaad.unicode(uni, true) : own;
}

// The same, word by word (split at spaces only), for a card that marks the heard words.
function shownWords(uni) {
  return shownText(uni).split(/\s+/).filter(Boolean);
}

module.exports = { readPangti, shownText, shownWords };
