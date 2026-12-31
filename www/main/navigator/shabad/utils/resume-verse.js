// Where a freshly loaded list starts on screen.
//   verses: the loaded list ([{ verseId }]); wanted: the verse the pane was opened at (null: none);
//   baniType: 'shabad' | 'bani' | 'ceremony'.
// Returns { verseId, index } to show, or null to leave the screen as it is.
// - No verse asked for (a sevadaar opening a Bani by hand): the first line.
// - The verse asked for is in the list: that verse.
// - A Bani opened at a pangti this list does not hold (Khalis Autopilot opened it at the pangti being
//   sung, and this load is for a Bani length without it): nothing. Never the first line: the list that
//   holds the pangti, or the next pangti followed, places the screen.
// - Anything else not found: the first line, as before.
function resumeVerse(verses, wanted, baniType) {
  if (!verses || !verses.length) return null;
  if (wanted == null || wanted === '') return { verseId: verses[0].verseId, index: 0 };
  const index = verses.findIndex((v) => v.verseId === wanted);
  if (index >= 0) return { verseId: wanted, index };
  if (baniType === 'bani') return null;
  return { verseId: verses[0].verseId, index: 0 };
}

module.exports = { resumeVerse };
