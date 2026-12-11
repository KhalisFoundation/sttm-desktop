const CONSTS = require('./constants');

const search = require('./realm-search');

const {
  query,
  loadShabad,
  loadBanis,
  loadBani,
  loadBaniIndex,
  loadCeremony,
  loadCeremonies,
  loadVerses,
  getAng,
  loadAng,
  getShabad,
  randomShabad,
  getVerse,
  getVerseTranslations,
} = search;

// Re-export CONSTS for use in other areas
module.exports = {
  CONSTS,
  query,
  loadShabad,
  loadBanis,
  loadBani,
  loadBaniIndex,
  loadCeremony,
  loadCeremonies,
  loadVerses,
  getAng,
  loadAng,
  getShabad,
  randomShabad,
  getVerse,
  getVerseTranslations,
};
