import React from 'react';
import PropTypes from 'prop-types';
import { useStoreState } from 'easy-peasy';
import { resultsTranslit } from '../../utils';

const ShabadVerse = ({
  activeVerse,
  changeHomeVerse,
  isHomeVerse,
  lineNumber,
  versesRead,
  activeVerseRef,
  updateTraversedVerse,
  verse,
  englishVerse,
  verseId,
  isFlowerVerse,
}) => {
  const resultsTransliteration = useStoreState(
    (state) => state.userSettings.resultsTransliteration,
  );
  const loadActiveClass = (verseObj, currentVerseId, verseIndex) =>
    Object.keys(verseObj).map((verseKey) => {
      if (Number(verseKey) === verseIndex && verseObj[verseKey] === currentVerseId) {
        return true;
      }
      return false;
    })[0];

  const selectVerse = () => {
    updateTraversedVerse(verseId, lineNumber);
  };
  const verseContent = () => {
    if (verse && resultsTransliteration) {
      // "Transliteration" on: the line as before, its transliteration under it.
      return (
        <span className="verse-content verse-content-translit" onClick={selectVerse}>
          <span className={`gurmukhi ${isFlowerVerse ? 'flower-verse' : ''}`}>{verse}</span>
          <span className="verse-translit">{resultsTranslit(verse)}</span>
        </span>
      );
    }
    if (verse) {
      return (
        <span
          className={`gurmukhi verse-content ${isFlowerVerse ? 'flower-verse' : ''}`}
          onClick={selectVerse}
        >
          {verse}
        </span>
      );
    }
    return (
      <span className="verse-content" onClick={selectVerse}>
        {englishVerse && englishVerse.split('<h1>')[1].split('</h1>')[0]}
      </span>
    );
  };

  return (
    <li
      id={`line-${lineNumber}`}
      value={lineNumber}
      ref={loadActiveClass(activeVerse, verseId, lineNumber) ? activeVerseRef : null}
      className={`shabad-pane-list shabad-li ${
        loadActiveClass(activeVerse, verseId, lineNumber) ? 'shabad-pane-active' : ''
      }`}
    >
      <span className="shabad-pane-controls">
        {versesRead.map(
          (isRead, index) => isRead === verseId && <i key={index} className="fa fa-fw fa-check" />,
        )}
      </span>
      {verseContent()}
      <i
        onClick={() => changeHomeVerse(lineNumber)}
        className={`fa ${isHomeVerse !== lineNumber ? `fa-home hoverIcon` : `fa-fw fa-home`}`}
      />
    </li>
  );
};

ShabadVerse.propTypes = {
  activeVerse: PropTypes.object,
  changeHomeVerse: PropTypes.func,
  isHomeVerse: PropTypes.number,
  lineNumber: PropTypes.number,
  versesRead: PropTypes.array,
  activeVerseRef: PropTypes.object,
  updateTraversedVerse: PropTypes.func,
  verse: PropTypes.string,
  englishVerse: PropTypes.string,
  verseId: PropTypes.number,
  isFlowerVerse: PropTypes.bool,
};

export default ShabadVerse;
