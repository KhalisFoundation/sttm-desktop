// The Ardas hold, strict (no app state; unit-tested in ardasRead.test.js). While the Ardas is said,
// the ardasia may say a pangti of Gurbani, or a whole couplet. That is part of the Ardas: nothing
// goes on the screen for it. A Shabad that is spoken (not sung) ends the hold only when it is being
// READ: different pangtis of that one Shabad heard one after another, as Sri Hukamnama Sahib or a
// paath is. Kirtan is told by the singing, in VoiceFollow.jsx.
// Only verse IDs and Shabad IDs are kept here, never any text.
/* eslint-disable no-param-reassign */ // s: the hold's own state, updated in place
const ARDAS_READ_LINES = 3; // different pangtis of one Shabad: a reading (a quoted couplet is two)
const ARDAS_READ_MS = 90000; // ...heard within this

const createArdasRead = () => ({ seen: new Map() }); // shabadId -> Map(verseId -> last heard, ms)

// A pangti of this Shabad was found while the Ardas hold is on. True once the Shabad is being read.
function ardasReadSeen(s, shabadId, verseId, now) {
  if (shabadId == null || verseId == null) return false;
  s.seen.forEach((lines, id) => {
    lines.forEach((t, v) => {
      if (now - t > ARDAS_READ_MS) lines.delete(v);
    });
    if (!lines.size) s.seen.delete(id);
  });
  let lines = s.seen.get(shabadId);
  if (!lines) {
    lines = new Map();
    s.seen.set(shabadId, lines);
  }
  lines.set(verseId, now);
  return lines.size >= ARDAS_READ_LINES;
}

// How many different pangtis of this Shabad have been heard so far (for the session log).
const ardasReadCount = (s, shabadId) => (s.seen.has(shabadId) ? s.seen.get(shabadId).size : 0);

module.exports = {
  ARDAS_READ_LINES,
  ARDAS_READ_MS,
  createArdasRead,
  ardasReadSeen,
  ardasReadCount,
};
