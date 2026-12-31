// Which translator's text goes up for a pangti.
// English: the sevadaar's chosen source comes first; when it has nothing for this pangti (or its database is
// not on this computer), the next source that does is used.
// Teeka: only the chosen source. When it has none for this pangti, no teeka is shown. The Bani Overlay does
// not follow the chosen source: it asks without one, and gets the first in the order that has text.
const ENGLISH_SOURCES = ['bdb', 'ms', 'ssk'];
const TEEKA_SOURCES = ['bdb', 'ss', 'ft', 'ms'];

const pick = (texts, order, chosen) => {
  if (!texts) return '';
  const source = [chosen, ...order].find((name) => name && texts[name]);
  return source ? texts[source] : '';
};

const pickEnglish = (translations, chosen) =>
  pick(translations && translations.en, ENGLISH_SOURCES, chosen);

const pickTeeka = (translations, chosen) =>
  pick(translations && translations.pu, chosen ? [] : TEEKA_SOURCES, chosen);

module.exports = { pickEnglish, pickTeeka };
