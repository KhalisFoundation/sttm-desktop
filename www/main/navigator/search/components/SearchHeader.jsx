import React, { useEffect, useState } from 'react';
import { useStoreState, useStoreActions } from 'easy-peasy';
import banidb from '../../../common/constants/banidb';
import { i18n } from '../../../common/i18n';

const remote = require('@electron/remote');

const analytics = remote.getGlobal('analytics');

function SearchHeader() {
  // For responsiveness
  const [width, setWidth] = useState(window.innerWidth);
  const breakpoint = 1440;
  const resizeFn = () => {
    setWidth(window.innerWidth);
  };

  useEffect(() => {
    window.addEventListener('resize', resizeFn);
    return () => {
      window.removeEventListener('resize', resizeFn);
    };
  }, []);

  const gurmukhiSearchText = banidb.GURMUKHI_SEARCH_TEXTS;
  const gurmukhiSearchTypes = Object.keys(gurmukhiSearchText);
  const englishSearchText = banidb.ENGLISH_SEARCH_TEXTS;
  const englishSearchTypes = Object.keys(englishSearchText);

  const { currentLanguage, currentSearchType } = useStoreState((state) => state.navigator);
  const { setCurrentSearchType, setCurrentLanguage } = useStoreActions((state) => state.navigator);
  // One switch for transliteration under every result, in the Shabad list and in Voice
  // Autopilot (the same option as Settings > App Settings).
  const { resultsTransliteration } = useStoreState((state) => state.userSettings);
  const { setResultsTransliteration } = useStoreActions((state) => state.userSettings);
  const toggleResultsTranslit = () => {
    setResultsTransliteration(!resultsTransliteration);
    analytics.trackEvent({
      category: 'search',
      action: 'results-transliteration',
      label: resultsTransliteration ? 'off' : 'on',
    });
  };

  const handleLanguageChange = (event) => {
    if (event.target.value === 'en' && currentSearchType !== 3) {
      setCurrentSearchType(3);
    }
    if (event.target.value !== 'en' && currentSearchType !== 0) {
      setCurrentSearchType(0);
    }
    if (currentLanguage !== event.target.value) {
      setCurrentLanguage(event.target.value);
    }
    analytics.trackEvent({
      category: 'search',
      action: 'language',
      label: event.target.value,
    });
  };
  const handleSearchType = (event) => {
    if (currentSearchType !== parseInt(event.target.value, 10)) {
      setCurrentSearchType(parseInt(event.target.value, 10));
    }
    analytics.trackEvent({
      category: 'search',
      action: 'search-type',
      label: event.target.value,
    });
  };

  const handleSearchOption = (event) => {
    if (event.target.checked && currentSearchType !== parseInt(event.target.value, 10)) {
      setCurrentSearchType(parseInt(event.target.value, 10));
    }
    analytics.trackEvent({
      category: 'search',
      action: 'search-option',
      label: event.target.value,
    });
  };

  return (
    <>
      <div className="left-pane">
        <div className="language-selector">
          <label className="gurmukhi language-btn-label">
            <span className="label-text">gurmuKI</span>
            <input
              type="radio"
              className="language-radio-btn"
              value="gr"
              id="gurmukhi-language"
              checked={currentLanguage === 'gr'}
              onChange={handleLanguageChange}
            />
            <span className="checkmark"></span>
          </label>
          <label className="english language-btn-label">
            <span className="label-text">English</span>
            <input
              type="radio"
              className="language-radio-btn"
              value="en"
              id="english-language"
              onChange={handleLanguageChange}
              checked={currentLanguage === 'en'}
            />
            <span className="checkmark"></span>
          </label>
        </div>
        <button
          type="button"
          className={`results-translit-btn${resultsTransliteration ? ' is-on' : ''}`}
          aria-pressed={!!resultsTransliteration}
          title={i18n.t('SEARCH.TRANSLITERATION_TIP')}
          onClick={toggleResultsTranslit}
        >
          {i18n.t('SEARCH.TRANSLITERATION')}
        </button>
      </div>
      <>
        {currentLanguage === 'gr' ? (
          <>
            {width < breakpoint ? (
              <div className="search-select">
                <select onChangeCapture={handleSearchType}>
                  {gurmukhiSearchTypes.map((value) => (
                    <option key={value} value={value}>
                      {i18n.t(`SEARCH.${gurmukhiSearchText[value]}`)}
                    </option>
                  ))}
                </select>
              </div>
            ) : (
              <div className="search-type">
                {gurmukhiSearchTypes.map((value) => (
                  <React.Fragment key={value}>
                    <input
                      className="search-type-checkbox"
                      id={value}
                      type="radio"
                      value={value}
                      onChange={handleSearchOption}
                      name="search-input"
                      checked={parseInt(value, 10) === currentSearchType}
                    />
                    <span className="search-type-checkmark"></span>
                    <label htmlFor={value} className="search-type-label">
                      {i18n.t(`SEARCH.${gurmukhiSearchText[value]}`)}
                    </label>
                  </React.Fragment>
                ))}
              </div>
            )}{' '}
          </>
        ) : (
          <>
            {width < breakpoint ? (
              <div className="search-select">
                <select onChangeCapture={handleSearchType}>
                  {englishSearchTypes.map((value) => (
                    <option key={value} value={value}>
                      {i18n.t(`SEARCH.${englishSearchText[value]}`)}
                    </option>
                  ))}
                </select>
              </div>
            ) : (
              <div className="search-type">
                {englishSearchTypes.map((value) => (
                  <React.Fragment key={value}>
                    <input
                      id={value}
                      type="radio"
                      value={value}
                      name="search-input"
                      className="search-type-checkbox"
                      onChange={handleSearchOption}
                      checked={parseInt(value, 10) === currentSearchType}
                    />
                    <span className="search-type-checkmark"></span>
                    <label htmlFor={value} className="search-type-label">
                      {i18n.t(`SEARCH.${englishSearchText[value]}`)}
                    </label>
                  </React.Fragment>
                ))}
              </div>
            )}
          </>
        )}
      </>
    </>
  );
}

export default SearchHeader;
