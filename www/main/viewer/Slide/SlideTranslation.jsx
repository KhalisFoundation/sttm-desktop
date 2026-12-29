import React, { useMemo } from 'react';
import PropTypes from 'prop-types';
import { useStoreState } from 'easy-peasy';

import { pickEnglish } from '../../common/utils/translation-source';

const SlideTranslation = ({ getFontSize, translationObj, translationHTML, lang, position }) => {
  const {
    content1FontSize,
    content2FontSize,
    content3FontSize,
    instructionsFontSize,
    translationEnglishSource,
  } = useStoreState((state) => state.userSettings);
  const fontSizes = [content1FontSize, content2FontSize, content3FontSize];

  // Read while drawing (not one step later), so the translation is on screen with its pangti.
  const translationString = useMemo(() => {
    if (!translationObj) return null;
    switch (lang) {
      case 'translation-english':
        return pickEnglish(translationObj, translationEnglishSource) || null;
      case 'translation-spanish':
        return (translationObj.es && translationObj.es.sn) || null;
      case 'translation-hindi':
        return (translationObj.hi && translationObj.hi.ss) || null;
      default:
        return null;
    }
  }, [translationObj, lang, translationEnglishSource]);

  let translationMarkup;

  const customStyle = translationHTML
    ? getFontSize(instructionsFontSize)
    : getFontSize(fontSizes[position]);

  const scriptClass = {
    'translation-hindi': 'devanagari',
  }[lang];

  const langAttr = {
    'translation-english': 'en',
    'translation-spanish': 'es',
    'translation-hindi': 'hi',
  }[lang];

  const className = ['slide-translation', scriptClass].filter(Boolean).join(' ');

  if (translationHTML) {
    translationMarkup = (
      <div
        className={`${className} custom-english`}
        style={customStyle}
        lang={langAttr}
        dangerouslySetInnerHTML={{ __html: translationHTML }}
      />
    );
  } else if (translationString) {
    translationMarkup = (
      <div className={className} style={customStyle} lang={langAttr}>
        {translationString}
      </div>
    );
  } else {
    translationMarkup = <div className={className} style={customStyle} lang={langAttr}></div>;
  }

  return translationMarkup;
};

SlideTranslation.propTypes = {
  getFontSize: PropTypes.func,
  translationObj: PropTypes.object,
  lang: PropTypes.string,
};

export default SlideTranslation;
