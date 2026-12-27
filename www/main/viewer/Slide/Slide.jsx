import React, { useEffect, useMemo, useRef } from 'react';
import PropTypes from 'prop-types';
import { useStoreState } from 'easy-peasy';
import { CSSTransition, TransitionGroup } from 'react-transition-group';

import SlideTeeka from './SlideTeeka';
import SlideGurbani from './SlideGurbani';
import SlideTranslation from './SlideTranslation';
import SlideTransliteration from './SlideTransliteration';
import SlideAnnouncement from './SlideAnnouncement';

const aiTranslationDB = require('../../banidb/pss-db');

global.platform = require('../../desktop_scripts');

/**
 * Parse translations JSON and, when the selected English source is served by
 * the AI translations database, inject that source's text under its own key
 * (e.g. translations.en.pss) so SlideTranslation can read it as usual.
 */
const getTranslationsWithPSS = (verseObj, source) => {
  const translations = JSON.parse(verseObj.Translations);
  if (!aiTranslationDB.isAiSource(source)) {
    return translations;
  }

  const translationText = aiTranslationDB.getTranslation(verseObj.ID, source);
  if (translationText) {
    if (!translations.en) {
      translations.en = {};
    }
    translations.en[source] = translationText;
  }
  return translations;
};

const FADE_TIMEOUTS = {
  'cross-fade': { enter: 300, exit: 300 },
  // the next pangti waits until the one before it has gone
  'fade-out-in': { enter: 500, exit: 250 },
};

const Slide = React.memo((props) => {
  const { verseObj, nextLineObj, isMiscSlide, continuousView, updateVerseRef } = props;
  const {
    larivaar,
    larivaarAssist,
    larivaarAssistType,
    leftAlign,
    vishraamSource,
    vishraamType,
    displayNextLine,
    content1,
    content2,
    content3,
    content1Visibility,
    content2Visibility,
    content3Visibility,
    akhandpatt,
    slideChange,
    translationEnglishSource,
  } = useStoreState((state) => state.userSettings);

  const { activeVerseId } = useStoreState((state) => state.navigator);
  const showContinuousVerses = akhandpatt || continuousView;
  // Next Line stays the sevadaar's own setting; Akhand Paath view already shows the lines that follow,
  // so it is simply not drawn there instead of being switched off.
  const showNextLine = displayNextLine && !showContinuousVerses;

  const activeVerseRef = useRef(null);

  const visibilityStates = [content1Visibility, content2Visibility, content3Visibility];

  const getLarivaarAssistClass = () => {
    if (larivaarAssist) {
      return larivaarAssistType === 'single-color'
        ? 'larivaar-assist-single-color'
        : 'larivaar-assist-multi-color';
    }
    return '';
  };
  const getVishraamType = () =>
    vishraamType === 'colored-words' ? 'vishraam-colored' : 'vishraam-gradient';

  const getFontSize = (verseType) => ({ fontSize: `${verseType}vh` });

  // Chromecast gets the slide that is up now (it waits for a running fade by itself).
  useEffect(() => {
    if (!showContinuousVerses) global.platform.ipc.send('cast-to-receiver');
  }, [verseObj, isMiscSlide, showContinuousVerses]);

  useEffect(() => {
    // The Akhand Paath view scrolls its list in one place (ShabadDeck, verse-scroll.js).
    if (showContinuousVerses) return;
    setTimeout(() => {
      if (activeVerseRef && activeVerseRef.current?.className.includes('active-viewer-verse')) {
        activeVerseRef.current.scrollIntoView({
          behavior: 'smooth',
          block: 'center',
        });
      }
    }, 100);
  }, [verseObj && verseObj.ID, akhandpatt, showContinuousVerses]);

  // Worked out while drawing, so a pangti is never on screen without its translations:
  // built one step later, a newly shown Shabad or Bani stood as Gurbani alone for up to a
  // second in the Akhand Paath view.
  const orderMarkup = useMemo(
    () =>
      [content1, content2, content3].map((content, index) => {
        if (visibilityStates[index]) {
          if (content.includes('teeka')) {
            return (
              verseObj &&
              verseObj.Translations && (
                <SlideTeeka
                  getFontSize={getFontSize}
                  teekaObj={JSON.parse(verseObj.Translations)}
                  key={`line-${index}`}
                  position={index}
                />
              )
            );
          }
          if (content.includes('translation')) {
            return (
              verseObj &&
              verseObj.Translations && (
                <SlideTranslation
                  getFontSize={getFontSize}
                  translationObj={getTranslationsWithPSS(verseObj, translationEnglishSource)}
                  key={`line-${index}`}
                  lang={content}
                  position={index}
                />
              )
            );
          }
          if (content.includes('transliteration')) {
            return (
              verseObj &&
              verseObj.Gurmukhi && (
                <SlideTransliteration
                  getFontSize={getFontSize}
                  gurmukhiString={verseObj.Gurmukhi}
                  key={`line-${index}`}
                  lang={content}
                  position={index}
                />
              )
            );
          }
        }
        return null;
      }),
    [
      content1,
      content2,
      content3,
      content1Visibility,
      content2Visibility,
      content3Visibility,
      verseObj,
      // the AI sources are injected per source, so the markup has to be rebuilt
      // when the selection changes and not only when the verse does
      translationEnglishSource,
    ],
  );

  const isOnlyGurbaniVisible = () => {
    const hasOrderMarkup = orderMarkup && orderMarkup.some((item) => item !== null);
    const hasEnglishTranslation = verseObj && verseObj.English;
    const hasNextLine = showNextLine && nextLineObj;

    return !hasOrderMarkup && !hasEnglishTranslation && !hasNextLine;
  };

  const slide = verseObj && (
    <div
      className={`verse-slide ${leftAlign ? ' slide-left-align' : ''} ${
        isOnlyGurbaniVisible() ? ' only-gurbani' : ''
      }`}
    >
      {verseObj.Gurmukhi && (
        <h1
          className={`slide-gurbani ${getLarivaarAssistClass()} ${getVishraamType()} ${
            activeVerseId === verseObj.ID ? 'active-viewer-verse' : ''
          }`}
          ref={(el) => {
            // the slide that is fading out unmounts later: it must not clear the new one's
            if (el) activeVerseRef.current = el;
          }}
          style={{
            fontWeight: 'normal', // adding style here to reach chromecast
          }}
        >
          <SlideGurbani
            getFontSize={getFontSize}
            gurmukhiString={verseObj.Gurmukhi}
            larivaar={larivaar}
            vishraamPlacement={verseObj.Visraam ? JSON.parse(verseObj.Visraam) : {}}
            vishraamSource={vishraamSource}
          />
        </h1>
      )}

      {orderMarkup !== null && orderMarkup}

      {verseObj.English && (
        <SlideTranslation getFontSize={getFontSize} translationHTML={verseObj.English} />
      )}

      {showNextLine && nextLineObj && (
        <div
          className={`slide-next-line slide-gurbani ${getLarivaarAssistClass()} ${getVishraamType()}`}
        >
          <SlideGurbani
            getFontSize={getFontSize}
            gurmukhiString={nextLineObj.Gurmukhi}
            larivaar={larivaar}
            vishraamPlacement={nextLineObj.Visraam ? JSON.parse(nextLineObj.Visraam) : {}}
            vishraamSource={vishraamSource}
          />
        </div>
      )}
    </div>
  );

  // How the next pangti comes up (Settings, Slide Transitions). Instant: it replaces the one
  // before it. The other two fade; the timings match .fade-* in _verse-slide.scss.
  const fadeTimeout = showContinuousVerses ? undefined : FADE_TIMEOUTS[slideChange];

  return isMiscSlide ? (
    <div className="verse-slide-wrapper">
      {isMiscSlide && <SlideAnnouncement getFontSize={getFontSize} isMiscSlide={isMiscSlide} />}
    </div>
  ) : (
    verseObj && (
      <div
        className={showContinuousVerses ? '' : `verse-slide-wrapper slide-change-${slideChange}`}
        id={`verse-${verseObj.ID}`}
        ref={(el) => {
          updateVerseRef(verseObj.ID, el);
        }}
        data-verseid={verseObj.ID}
      >
        {fadeTimeout ? (
          <TransitionGroup component={null}>
            <CSSTransition key={verseObj.ID} timeout={fadeTimeout} classNames="fade">
              {slide}
            </CSSTransition>
          </TransitionGroup>
        ) : (
          slide
        )}
      </div>
    )
  );
});

Slide.displayName = 'Slide';

Slide.propTypes = {
  verseObj: PropTypes.object,
  nextLineObj: PropTypes.object,
  isMiscSlide: PropTypes.bool,
  continuousView: PropTypes.bool,
  bgColor: PropTypes.string,
  updateVerseRef: PropTypes.func,
};

export default Slide;
