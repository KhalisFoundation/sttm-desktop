import anvaad from 'anvaad-js';

// The transliteration under a pangti in Khalis Autopilot's results: 'none', 'english' or 'hindi'.
export const RESULTS_TRANSLIT = ['none', 'english', 'hindi'];

// The saved choice. It was a switch at first: on meant English.
export const resultsTranslitChoice = (saved) => {
  if (saved === true) return 'english';
  return RESULTS_TRANSLIT.includes(saved) ? saved : 'none';
};

// Transliteration of a line written in the app's Gurmukhi font encoding, as the database gives it to
// the navigator. The Gurbani line itself is always shown unchanged above it.
const resultsTranslit = (akhar, choice) => {
  if (!akhar || choice === 'none') return '';
  return choice === 'hindi' ? anvaad.translit(akhar, 'devnagri') : anvaad.translit(akhar);
};

export default resultsTranslit;
