// Which translator's English goes up for a pangti. The sevadaar's chosen source always comes first; when
// it has nothing for this pangti (or its database is not on this computer), the next source that does is
// used, in the order the Bani Overlay uses, so the slide is not empty while the overlay shows English.
const ENGLISH_SOURCES = ['bdb', 'ms', 'ssk'];

const pickEnglish = (translations, chosen) => {
  const english = translations && translations.en;
  if (!english) return '';
  const source = [chosen, ...ENGLISH_SOURCES].find((name) => name && english[name]);
  return source ? english[source] : '';
};

module.exports = { pickEnglish };
