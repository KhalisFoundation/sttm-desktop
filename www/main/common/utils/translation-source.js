// Which translator's text goes up for a pangti. The sevadaar's chosen source always comes first; when it
// has nothing for this pangti (or its database is not on this computer), the next source that does is used.
// The sangat screen and the Bani Overlay share these orders, so one never shows a translation while the
// other stays empty.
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
  pick(translations && translations.pu, TEEKA_SOURCES, chosen);

module.exports = { pickEnglish, pickTeeka };
