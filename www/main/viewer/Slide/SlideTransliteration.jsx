import React, { useMemo } from 'react';
import PropTypes from 'prop-types';
import { useStoreState } from 'easy-peasy';
import anvaad from 'anvaad-js';

const SlideTransliteration = ({ getFontSize, gurmukhiString, lang, position }) => {
  const { content1FontSize, content2FontSize, content3FontSize } = useStoreState(
    (state) => state.userSettings,
  );
  const fontSizes = [content1FontSize, content2FontSize, content3FontSize];

  // Worked out while drawing (not one step later), so it is on screen with its pangti.
  const transliterationString = useMemo(() => {
    switch (lang) {
      case 'transliteration-english':
        return anvaad.translit(gurmukhiString);
      case 'transliteration-punjabi':
        return anvaad.translit(gurmukhiString || '', 'shahmukhi');
      case 'transliteration-hindi':
        return anvaad.translit(gurmukhiString || '', 'devnagri');
      default:
        return null;
    }
  }, [gurmukhiString, lang]);

  const customStyle = getFontSize(fontSizes[position]);

  const scriptClass = {
    'transliteration-punjabi': 'shahmukhi',
    'transliteration-hindi': 'devanagari',
  }[lang];

  const langAttr = {
    'transliteration-english': 'en',
    'transliteration-punjabi': 'pa-Arab',
    'transliteration-hindi': 'hi',
  }[lang];

  const className = ['slide-transliteration', scriptClass].filter(Boolean).join(' ');

  return (
    transliterationString && (
      <div className={className} style={customStyle} lang={langAttr}>
        {transliterationString}
      </div>
    )
  );
};

SlideTransliteration.propTypes = {
  getFontSize: PropTypes.func,
  gurmukhiString: PropTypes.string,
  lang: PropTypes.string,
  position: PropTypes.number,
};

export default SlideTransliteration;
