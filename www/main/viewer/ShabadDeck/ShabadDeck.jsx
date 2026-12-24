import React, { useState, useEffect, useLayoutEffect, useRef } from 'react';
import { useStoreActions, useStoreState } from 'easy-peasy';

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
import { useShabadInfo } from '../hooks/use-shabad-info';
import { BASE_BANI_OPTIONS } from '../../banidb/constants';
import { i18n } from '../../common/i18n';

const os = require('os');
const aiTranslationDB = require('../../banidb/pss-db');
const { createVerseScroller } = require('../utils/verse-scroll');

const platform = os.platform();

const themes = require('../../../configs/themes.json');

function ShabadDeck() {
  const {
    activeShabadId,
    activePaneId,
    activeVerseId,
    isMiscSlide,
    miscSlideText,
    sundarGutkaBaniId,
    isSundarGutkaBani,
    ceremonyId,
    isCeremonyBani,
    minimizedBySingleDisplay,
    pane1,
    pane2,
    pane3,
    filteredBaniOptions,
  } = useStoreState((state) => state.navigator);

  const { setFilteredBaniOptions } = useStoreActions((state) => state.navigator);

  const {
    theme: currentTheme,
    akhandpatt,
    baniLength,
    displayNextLine,
    themeBg,
    currentWorkspace,
    defaultPaneId,
    teekaSource,
    translationEnglishSource,
  } = useStoreState((state) => state.userSettings);
  const { containerPadding } = useStoreState((state) => state.viewerSettings);
  const showContinuousVerses = akhandpatt;
  const [activeVerse, setActiveVerse] = useState([]);
  const [nextVerse, setNextVerse] = useState({});
  const verseRefKeys = useRef([]);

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

  const getFilteredBaniOptions = () => {
    if (!activeVerse.length) return BASE_BANI_OPTIONS;

    try {
      const translations = JSON.parse(activeVerse[0].Translations);

      // Inject the AI translation when one of its sources is selected, so the
      // English option's visibility is computed from the text actually shown
      if (aiTranslationDB.isAiSource(translationEnglishSource)) {
        const translationText = aiTranslationDB.getTranslation(
          activeVerse[0].ID,
          translationEnglishSource,
        );
        if (translationText) {
          if (!translations.en) translations.en = {};
          translations.en[translationEnglishSource] = translationText;
        }
      }

      const visibilityMap = {
        'teeka-punjabi': translations?.pu?.[teekaSource]?.length,
        'translation-english': translations?.en?.[translationEnglishSource]?.length,
        'translation-hindi': translations?.hi?.ss?.length,
        'translation-spanish': translations?.es?.sn?.length,
        'transliteration-english': true,
        'transliteration-hindi': true,
      };

      return BASE_BANI_OPTIONS.map((group) => ({
        ...group,
        options: group.options.filter((option) => visibilityMap[option.id]),
      }));
    } catch (error) {
      return BASE_BANI_OPTIONS;
    }
  };

  const classNames = (...classes) => classes.filter(Boolean).join(' ');

  // Shabad info is only shown for shabads (banis and ceremonies mix Angs), and
  // only while there's something to show; otherwise the display is unchanged.
  const isShabad = !isMiscSlide && !isSundarGutkaBani && !isCeremonyBani;
  const shabadInfoDetails = useShabadInfo(isShabad ? activeVerse[0] : null);
  const showsShabadInfo = shabadInfoDetails.length > 0;

  // The bar comes and goes on its own (once the details load, and when the
  // "Show for n seconds" time is up), not only on a line change, so recast then.
  const shabadInfoKey = shabadInfoDetails.join('|');
  useEffect(() => {
    global.platform.ipc.send('cast-to-receiver');
  }, [shabadInfoKey]);

  useEffect(() => {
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
        loadShabadVerse(currentShabad, activeVerseId).then((result) =>
          (result || []).map((activeRes) => setActiveVerse([activeRes])),
        );
        // load next line of searched shabad verse from db
        if (displayNextLine && !isMiscSlide) {
          loadShabadVerse(currentShabad, activeVerseId, displayNextLine).then((result) => {
            if (result && result.length) {
              result.map((activeRes) => setNextVerse(activeRes));
            } else {
              setNextVerse(bakeEmptyVerse());
            }
          });
        }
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
        loadBaniVerse(
          sundarGutkaBaniId,
          activeVerseId,
          baniLengthCols[baniLength],
          // mangalPosition,
        ).then((rows) => {
          if (rows.length > 1) {
            setActiveVerse([rows[0]]);
          } else if (rows.length === 1) {
            setActiveVerse([...rows]);
          }
        });
        // load next line of bani
        if (displayNextLine && !isMiscSlide) {
          loadBaniVerse(
            sundarGutkaBaniId,
            activeVerseId,
            baniLengthCols[baniLength],
            displayNextLine,
            // mangalPosition,
          ).then((rows) => {
            if (rows.length === 1) {
              setNextVerse(...rows);
            } else {
              setNextVerse(bakeEmptyVerse());
            }
          });
        }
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

  // Akhand Paath view: keep the current pangti in the middle of the screen. A step to the
  // next pangti glides; a new Shabad is shown at its place at once (see verse-scroll.js).
  // Before paint, so the new Shabad is never seen at the old one's scroll position.
  useLayoutEffect(() => {
    // No list on screen (another view, or a slide such as the Waheguru slide is up): the
    // list is drawn afresh when it comes back, so it is placed at once then, not glided to
    // from the top.
    if (!activeVerseId || !showContinuousVerses || !listKey) {
      scrolledListRef.current = '';
      return;
    }
    // The new pangti's id arrives before its Shabad is loaded: wait for the list.
    const verseDOM = verseRefs.current[activeVerseId];
    if (!verseDOM) return;
    // The Gurbani line itself goes to the middle, not the row with its translations.
    const line = verseDOM.querySelector('.slide-gurbani') || verseDOM;
    const isNewList = scrolledListRef.current !== listKey;
    scrolledListRef.current = listKey;
    if (isNewList) scrollerRef.current.jump(line);
    else scrollerRef.current.glide(line);
  }, [activeVerseId, showContinuousVerses, listKey]);

  useEffect(() => () => scrollerRef.current.stop(), []);

  useEffect(() => {
    if (isMiscSlide) {
      loadedListRef.current = '';
      if (activeVerse.length !== 0) {
        setActiveVerse([]);
      }
    }
  }, [isMiscSlide]);

  useEffect(() => {
    const updatedOptions = getFilteredBaniOptions().filter((option) => option.options.length);
    setFilteredBaniOptions(updatedOptions);
    global.platform.ipc.send(
      'update-global-setting',
      JSON.stringify({
        actionName: `setFilteredBaniOptions`,
        payload: updatedOptions,
        settingType: 'navigator',
      }),
    );
  }, [activeVerse, setFilteredBaniOptions, translationEnglishSource, teekaSource]);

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
          currentWorkspace === i18n.t('WORKSPACES.SINGLE_DISPLAY') && 'single-display-mode',
          miscSlideText === '' && 'empty-slide',
          minimizedBySingleDisplay && 'single-display-minimized',
          showContinuousVerses && !isMiscSlide && 'akhandpatt-view',
          platform === 'win32' && 'win32',
          `theme-${getCurrentThemeInstance().key}`,
          // The info bar sits under the slide, which shrinks to make room.
          showsShabadInfo && 'shabad-deck--with-info',
        )}
        style={applyTheme()}
      >
        {!minimizedBySingleDisplay && (
          <QuickTools
            isMiscSlide={isMiscSlide}
            baniOptions={filteredBaniOptions.length ? filteredBaniOptions : BASE_BANI_OPTIONS}
          />
        )}
        {!minimizedBySingleDisplay && !akhandpatt && <PaddingTools isMiscSlide={isMiscSlide} />}
        <div
          id="viewer-container-slide-wrapper"
          style={{
            padding: `${containerPadding.top}px ${containerPadding.right}px ${containerPadding.bottom}px ${containerPadding.left}px`,
          }}
        >
          {/* A slide (Waheguru, an announcement) is drawn once, not once per row of a list that is
              still loaded for a moment. */}
          {activeVerse.length && !isMiscSlide ? (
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
          )}
        </div>
        {showsShabadInfo ? (
          <ShabadInfo
            details={shabadInfoDetails}
            color={getCurrentThemeInstance()['translation-color']}
          />
        ) : null}
      </div>
      {/* The info bar carries the logo while it's shown. */}
      {!showsShabadInfo && <ViewerIcon className="viewer-logo" />}
    </>
  );
}

export default ShabadDeck;
