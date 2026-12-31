import React, { useState, useEffect, useLayoutEffect, useRef, useMemo } from 'react';
import { useStoreState } from 'easy-peasy';

import Slide from '../Slide/Slide';
import QuickTools from '../Slide/QuickTools';

import {
  loadShabadVerse,
  loadBaniVerse,
  loadBani,
  loadCeremony,
  loadShabad,
} from '../../navigator/utils';
import ViewerIcon from '../icons/ViewerIcon';
import PaddingTools from '../Slide/PaddingTools';
import AutoPlayIcon from '../Slide/AutoPlayIcon';
import { ShabadInfo } from '../Slide/ShabadInfo';
import { TranslationReviewQr } from '../Slide/TranslationReviewQr';
import { ShabadOverview } from '../Slide/ShabadOverview';
import { useShabadInfo } from '../hooks/use-shabad-info';
import { useTranslationReviewQr } from '../hooks/use-translation-review-qr';
import { useAiTranslationsVersion } from '../../common/hooks/useAiTranslationsVersion';
import { i18n } from '../../common/i18n';

const os = require('os');
const remote = require('@electron/remote');
const { createVerseScroller } = require('../utils/verse-scroll');
const aiTranslationDB = require('../../banidb/pss-db');

const platform = os.platform();

// The viewer also runs in a webview inside the main window, as the preview in
// the Presenter and Multi-Pane workspaces and as the display in Single-Display.
const isInAppViewer = remote.getCurrentWebContents().getType() === 'webview';

const themes = require('../../../configs/themes.json');

function ShabadDeck() {
  const {
    activeShabadId,
    activePaneId,
    activeVerseId,
    isMiscSlide,
    miscSlideText,
    shabadOverview,
    sundarGutkaBaniId,
    isSundarGutkaBani,
    ceremonyId,
    isCeremonyBani,
    minimizedBySingleDisplay,
    pane1,
    pane2,
    pane3,
  } = useStoreState((state) => state.navigator);

  const {
    theme: currentTheme,
    akhandpatt,
    akhandScrollPosition,
    baniLength,
    displayNextLine,
    themeBg,
    currentWorkspace,
    defaultPaneId,
    translationEnglishSource,
    shabadInfoTranslationReview,
  } = useStoreState((state) => state.userSettings);
  const { containerPadding } = useStoreState((state) => state.viewerSettings);
  const aiTranslationsVersion = useAiTranslationsVersion();
  const showContinuousVerses = akhandpatt;
  const [activeVerse, setActiveVerse] = useState([]);
  const [nextVerse, setNextVerse] = useState({});
  const verseRefKeys = useRef([]);

  const hasInstructions = useMemo(() => activeVerse.some((v) => v.English), [activeVerse]);
  const hasTranslation = useMemo(() => activeVerse.some((v) => v.Translations), [activeVerse]);
  const hasGurmukhi = useMemo(() => activeVerse.some((v) => v.Gurmukhi), [activeVerse]);

  const baniLengthCols = {
    short: 'existsSGPC',
    medium: 'existsMedium',
    long: 'existsTaksal',
    extralong: 'existsBuddhaDal',
  };

  const verseRefs = useRef({});
  // The list on screen in the Akhand Paath view: a new Shabad (or Bani) is a new list.
  let listOf = `s${activeShabadId}`;
  if (isSundarGutkaBani) listOf = `b${sundarGutkaBaniId}`;
  else if (isCeremonyBani) listOf = `c${ceremonyId}`;
  const listKey = activeVerse.length ? `${listOf}:${activeVerse[0].ID}:${activeVerse.length}` : '';
  const refsListRef = useRef('');
  if (refsListRef.current !== listKey) {
    // The same elements are reused for the new list, so the old list's ids must not
    // point at them any more.
    refsListRef.current = listKey;
    verseRefs.current = {};
    verseRefKeys.current = [];
  }
  const scrolledListRef = useRef('');
  // What the Akhand Paath view's list was last loaded for. A step to another pangti of the
  // same Shabad or Bani keeps the list: loading it again redrew every row on every pangti
  // (758 rows in Asa Di Vaar), which made the screen stutter.
  const loadedListRef = useRef('');
  const scrollerRef = useRef(null);
  if (!scrollerRef.current) scrollerRef.current = createVerseScroller();

  const updateVerseRef = (verseId, ref) => {
    if (ref) {
      verseRefs.current[verseId] = ref;
      if (!verseRefKeys.current.includes(verseId)) {
        verseRefKeys.current = [...verseRefKeys.current, verseId];
      }
    }
  };

  const getCurrentThemeInstance = () => themes.find((theme) => theme.key === currentTheme);

  const bakeThemeStyles = (themeInstance, themeObj) => {
    const backgroundImageObj =
      themeObj.type === 'default'
        ? {
            backgroundImage: `url('assets/img/custom_backgrounds/${themeInstance['background-image-full']}')`,
          }
        : {
            backgroundImage: `url('${themeObj.url}')`,
          };
    const backgroundColorObj = {
      backgroundColor: themeInstance['background-color'],
    };
    return themeInstance['background-image-full'] || themeObj.type === 'custom'
      ? backgroundImageObj
      : backgroundColorObj;
  };

  const applyTheme = () => {
    const themeInstance = getCurrentThemeInstance();
    return bakeThemeStyles(themeInstance, themeBg);
  };

  const applyOverlay = () => {
    const themeInstance = getCurrentThemeInstance();
    if (themeBg.type === 'video') {
      return themeInstance['background-color'];
    }
    return '';
  };

  const bakeEmptyVerse = () => ({
    Gurmukhi: '',
    Visraam: '',
  });

  // The pangti and its next line go up in one step: the slide is never blank between two
  // pangtis any more, so a next line that came later would first show the old one.
  const latestLoadRef = useRef(0);
  const showTogether = (loadingVerse, loadingNext) => {
    const load = latestLoadRef.current;
    Promise.all([loadingVerse, loadingNext]).then(([rows, nextRows]) => {
      // the sevadaar has moved on since
      if (load !== latestLoadRef.current) return;
      if (rows && rows.length) setActiveVerse([rows[0]]);
      if (loadingNext) setNextVerse((nextRows && nextRows[0]) || bakeEmptyVerse());
    });
  };

  const classNames = (...classes) => classes.filter(Boolean).join(' ');

  // Shabad info is only shown for shabads (banis and ceremonies mix Angs), and
  // only while there's something to show; otherwise the display is unchanged.
  const isShabad = !isMiscSlide && !isSundarGutkaBani && !isCeremonyBani;
  const shabadInfoDetails = useShabadInfo(isShabad ? activeVerse[0] : null);

  // The shabad overview (from the info button in the shabad pane) takes the
  // slide's place, without the info bar or the review QR code under it. A misc
  // slide still goes over it, and opening a line takes it down.
  const showsOverview = !!shabadOverview && isShabad;

  // While a shabad is on the display, whatever the translation source, the info
  // bar has a QR code linking to the verse's review page, where the sangat can
  // give feedback on its translation. It's for the sangat, so it isn't on the
  // in-app preview.
  const isSingleDisplay = currentWorkspace === i18n.t('WORKSPACES.SINGLE_DISPLAY');
  const showsReviewQr =
    shabadInfoTranslationReview && (!isInAppViewer || isSingleDisplay) && isShabad;
  const reviewQr = useTranslationReviewQr(
    showsReviewQr ? activeVerse[0]?.Shabads?.[0]?.ShabadID : undefined,
    showsReviewQr ? activeVerse[0]?.ID : undefined,
  );

  // The QR code names the translation shown for this verse, which is BaniDB's
  // when the selected AI source has none for it.
  const reviewSource = useMemo(() => {
    if (!activeVerse[0]?.Translations) return translationEnglishSource;
    try {
      return aiTranslationDB.getTranslationsWithAiSource(activeVerse[0], translationEnglishSource)
        .shownSource;
    } catch (error) {
      return translationEnglishSource;
    }
  }, [activeVerse, translationEnglishSource, aiTranslationsVersion]);

  // The bar is shown while there are details. Once it hides (or when it's off),
  // the QR code stays on its own, without the bar.
  const showsShabadInfo = !showsOverview && shabadInfoDetails.length > 0;
  const showsCompactQr = !showsOverview && !showsShabadInfo && !!reviewQr;

  // The bar comes and goes on its own (once the details or QR code load, and
  // when the "Show for n seconds" time is up), not only on a line change, so
  // recast then.
  const shabadInfoKey = shabadInfoDetails.join('|');
  useEffect(() => {
    global.platform.ipc.send('cast-to-receiver');
  }, [shabadInfoKey, reviewQr, reviewSource]);

  useEffect(() => {
    latestLoadRef.current += 1;
    let currentShabad = activeShabadId;
    if (!currentShabad) {
      const activePane = activePaneId || defaultPaneId;
      if (activePane === 1) {
        currentShabad = pane1.activeShabad;
      } else if (activePane === 2) {
        currentShabad = pane2.activeShabad;
      } else if (activePane === 3) {
        currentShabad = pane3.activeShabad;
      }
    }
    // A bani or ceremony has its own lookup below. Its line ids (1, 2, 3, …)
    // aren't verse ids, so looking them up in the pane's "shabad" (the bani
    // id) showed that shabad's verses instead, e.g. Japji Sahib's for Gur
    // Mantar (bani 1 → shabad 1).
    const isShabadShown = !isSundarGutkaBani && !isCeremonyBani;
    if (!isMiscSlide && activeVerseId && isShabadShown) {
      if (showContinuousVerses) {
        const wanted = `s${currentShabad}`;
        if (loadedListRef.current !== wanted) {
          loadedListRef.current = wanted;
          loadShabad(currentShabad).then((verses) => {
            if (loadedListRef.current === wanted) setActiveVerse(verses);
          });
        }
      } else {
        loadedListRef.current = '';
        showTogether(
          loadShabadVerse(currentShabad, activeVerseId),
          displayNextLine && loadShabadVerse(currentShabad, activeVerseId, displayNextLine),
        );
      }
    }
    if (!isMiscSlide && sundarGutkaBaniId && isSundarGutkaBani) {
      if (akhandpatt) {
        const wanted = `b${sundarGutkaBaniId}:${baniLength}`;
        if (loadedListRef.current !== wanted) {
          loadedListRef.current = wanted;
          // mangalPosition was removed from 3rd argument of loadBani
          loadBani(sundarGutkaBaniId, baniLengthCols[baniLength]).then((baniRows) => {
            if (loadedListRef.current === wanted) setActiveVerse([...baniRows]);
          });
        }
      } else {
        loadedListRef.current = '';
        // load current bani verse from db and set in the state
        // mangalPosition was removed from the arguments of loadBaniVerse
        const length = baniLengthCols[baniLength];
        showTogether(
          loadBaniVerse(sundarGutkaBaniId, activeVerseId, length),
          displayNextLine &&
            loadBaniVerse(sundarGutkaBaniId, activeVerseId, length, displayNextLine),
        );
      }
    }
    if (!isMiscSlide && ceremonyId && isCeremonyBani) {
      loadedListRef.current = '';
      loadCeremony(ceremonyId).then((ceremonyVersesArray) => {
        let ceremonyVerses;
        try {
          ceremonyVerses = ceremonyVersesArray.flat(1);
        } finally {
          const activeCeremonyVerse = ceremonyVerses.filter((ceremonyVerse) => {
            if (ceremonyVerse && ceremonyVerse.ID === activeVerseId) {
              return true;
            }
            return false;
          });
          // filters next line of ceremony verse
          const nextCeremonyVerse = ceremonyVerses.filter(
            (ceremonyVerse) => ceremonyVerse && ceremonyVerse.ID === activeVerseId + 1,
          );
          setNextVerse(...nextCeremonyVerse);
          if (akhandpatt) {
            setActiveVerse([...ceremonyVerses]);
          } else {
            setActiveVerse([...activeCeremonyVerse]);
          }
        }
      });
    }
  }, [
    activeShabadId,
    activeVerseId,
    showContinuousVerses,
    sundarGutkaBaniId,
    ceremonyId,
    akhandpatt,
    baniLength,
    displayNextLine,
    isMiscSlide,
    pane1,
    pane2,
    pane3,
  ]);

  // Akhand Paath view: keep the current pangti at the top of the screen, with the pangtis that
  // follow below it, or in the center (Settings, Scroll Position). A step to the next pangti glides; a new
  // Shabad is shown at its place at once (see verse-scroll.js).
  // Before paint, so the new Shabad is never seen at the old one's scroll position.
  useLayoutEffect(() => {
    // No list on screen (another view, or a slide such as the Waheguru slide is up): the
    // list is drawn afresh when it comes back, so it is placed at once then, not glided to
    // from the top.
    if (!activeVerseId || !showContinuousVerses || !listKey || showsOverview) {
      scrolledListRef.current = '';
      return;
    }
    // The new pangti's id arrives before its Shabad is loaded: wait for the list.
    const verseDOM = verseRefs.current[activeVerseId];
    if (!verseDOM) return;
    const isNewList = scrolledListRef.current !== listKey;
    scrolledListRef.current = listKey;
    const isCenter = akhandScrollPosition === 'center';
    if (isNewList) scrollerRef.current.jump(verseDOM, isCenter);
    else scrollerRef.current.glide(verseDOM, isCenter);
  }, [activeVerseId, showContinuousVerses, listKey, akhandScrollPosition, showsOverview]);

  useEffect(() => () => scrollerRef.current.stop(), []);

  useEffect(() => {
    if (isMiscSlide) {
      loadedListRef.current = '';
      if (activeVerse.length !== 0) {
        setActiveVerse([]);
      }
    }
  }, [isMiscSlide]);

  return (
    <>
      {activeVerse.length && akhandpatt ? <AutoPlayIcon /> : null}
      {themeBg.type === 'video' && (
        <>
          <video className="video-preview" src={themeBg.url} autoPlay muted loop />
          <div className="video-overlay" style={{ background: applyOverlay() }} />
        </>
      )}
      <div
        className={classNames(
          'shabad-deck',
          isSingleDisplay && 'single-display-mode',
          miscSlideText === '' && 'empty-slide',
          minimizedBySingleDisplay && 'single-display-minimized',
          showContinuousVerses && !isMiscSlide && 'akhandpatt-view',
          platform === 'win32' && 'win32',
          `theme-${getCurrentThemeInstance().key}`,
          // The info bar (or QR code) sits under the slide, which shrinks to
          // make room.
          (showsShabadInfo || showsCompactQr) && 'shabad-deck--with-info',
        )}
        style={applyTheme()}
      >
        {!minimizedBySingleDisplay && (
          <QuickTools
            isMiscSlide={isMiscSlide}
            hasInstructions={hasInstructions}
            hasTranslation={hasTranslation}
            hasGurmukhi={hasGurmukhi}
          />
        )}
        {!minimizedBySingleDisplay && !akhandpatt && <PaddingTools isMiscSlide={isMiscSlide} />}
        <div
          id="viewer-container-slide-wrapper"
          style={{
            padding: `${containerPadding.top}px ${containerPadding.right}px ${containerPadding.bottom}px ${containerPadding.left}px`,
          }}
        >
          {showsOverview && (
            <ShabadOverview shabadId={shabadOverview.shabadId} verseId={shabadOverview.verseId} />
          )}
          {/* A slide (Waheguru, an announcement) is drawn once, not once per row of a list that is
              still loaded for a moment. */}
          {!showsOverview &&
            (activeVerse.length && !isMiscSlide ? (
              activeVerse.map((activeVerseObj, index) => (
                <Slide
                  key={index}
                  verseObj={activeVerseObj}
                  nextLineObj={nextVerse}
                  isMiscSlide={isMiscSlide}
                  continuousView={showContinuousVerses}
                  updateVerseRef={updateVerseRef}
                  slideIndex={index}
                />
              ))
            ) : (
              <Slide isMiscSlide={isMiscSlide} bgColor={applyOverlay()} />
            ))}
        </div>
        {showsShabadInfo ? (
          <ShabadInfo
            details={shabadInfoDetails}
            color={getCurrentThemeInstance()['translation-color']}
          >
            {reviewQr && (
              <TranslationReviewQr
                src={reviewQr}
                source={reviewSource}
                color={getCurrentThemeInstance()['translation-color']}
              />
            )}
          </ShabadInfo>
        ) : null}
        {showsCompactQr && <TranslationReviewQr src={reviewQr} source={reviewSource} compact />}
      </div>
      {/* The info bar carries the logo while it's shown. */}
      {!showsShabadInfo && <ViewerIcon className="viewer-logo" />}
    </>
  );
}

export default ShabadDeck;
