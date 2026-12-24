import anvaad from 'anvaad-js';

// English (Roman) transliteration of a line written in the app's Gurmukhi font encoding, as the
// database gives it to the navigator. Used for the "Transliteration" option; the Gurbani line
// itself is always shown unchanged above it.
const resultsTranslit = (akhar) => (akhar ? anvaad.translit(akhar) : '');

export default resultsTranslit;
