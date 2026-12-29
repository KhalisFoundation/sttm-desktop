// The rows of the open Shabad or Bani that the teleprompter page shows: the pangtis exactly as the
// database gives them, without the rows that are not one (English headings, the Asa di Vaar flower, the lone
// comma some Banis have as a divider).
const teleprompterLines = (verses, isLeftOut = () => false) =>
  verses
    .map(({ verse, verseId, visraam }, index) => ({ index, verseId, text: verse, visraam }))
    .filter(({ text, verseId }) => text && text !== ',' && !isLeftOut(verseId))
    .map(({ index, text, visraam }) => ({ index, text, visraam }));

// Row of the current pangti, or null. A pangti can come more than once in a Bani, so the row the
// list has marked counts first, and only then the pangti's id.
const currentRow = (verses, activeVerse, activeVerseId) => {
  const marked = Number(Object.keys(activeVerse || {})[0]);
  if (verses[marked] && verses[marked].verseId === activeVerseId) return marked;
  const found = verses.findIndex(({ verseId }) => verseId === activeVerseId);
  return found >= 0 ? found : null;
};

module.exports = { teleprompterLines, currentRow };
