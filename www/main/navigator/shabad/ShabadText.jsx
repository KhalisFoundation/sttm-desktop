import React, { useState, useEffect, useRef } from 'react';
import { useStoreActions, useStoreState } from 'easy-peasy';
import { Virtuoso } from 'react-virtuoso';
import { ipcRenderer } from 'electron';
import PropTypes from 'prop-types';

import { loadShabad, loadBani, loadCeremony } from '../utils';
import { resumeVerse } from './utils/resume-verse';
import { ShabadVerse } from '../../common/sttm-ui';
import {
  changeHomeVerse,
  changeVerse,
  filterRequiredVerseItems,
  filterOverlayVerseItems,
  udpateHistory,
  scrollToVerse,
  saveToHistory,
  copyToClipboard,
  intelligentNextVerse,
  sendToBaniController,
  ASA_DI_VAAR_BANI_ID,
  isFlowerVerse,
} from './utils';
import ShabadOverviewRow, { hasOverview } from './ShabadOverviewRow';
import { track, createCounter } from '../../common/analytics';

// The list's header: the shabad's overview row, when it has one. Outside the
// component so the list doesn't remount it on every render.
const ListHeader = ({ context }) =>
  context.overview ? <ShabadOverviewRow {...context.overview} /> : null;

ListHeader.propTypes = {
  context: PropTypes.object,
};

const { listScrollAction } = require('../../addons/voice-follow/components/autopilotScreen');

const baniLengthCols = {
  short: 'existsSGPC',
  medium: 'existsMedium',
  long: 'existsTaksal',
  extralong: 'existsBuddhaDal',
};

// Controller panes share a display. A later click wins even if another pane loads last.
let selectedPane;

export const ShabadText = ({
  shabadId,
  baniType,
  paneAttributes,
  setPaneAttributes,
  currentPane,
  isProjection = false,
  projectionSource = false,
}) => {
  const [previousVerseIndex, setPreviousIndex] = useState();
  const [filteredItems, setFilteredItems] = useState([]);
  const [activeVerse, setActiveVerse] = useState({});
  const [rawVerses, setRawVerses] = useState([]);
  const [atHome, setHome] = useState(true);

  const virtuosoRef = useRef(null);
  const activeVerseRef = useRef(null);
  const listScrollRef = useRef(null);
  // Id of the shabad/bani whose verses are currently in filteredItems.
  const loadedShabadIdRef = useRef(null);
  const pending = useRef(null);
  const loadedBaniTypeRef = useRef(null);
  // The sevadaar's own scrolling of this list (controller only): while Autopilot moves the
  // line, a recent scroll keeps their view where it is (see listScrollAction).
  const userScrollAtRef = useRef(0);
  const visibleRangeRef = useRef(null);
  const positionItemsRef = useRef(null);
  const autopilotLive = useStoreState((state) => state.app.autopilotLive);

  const {
    activeVerseId,
    isMiscSlide,
    shabadOverview,
    isSundarGutkaBani,
    sundarGutkaBaniId,
    isCeremonyBani,
    ceremonyId,
    activeShabadId,
    verseHistory,
    initialVerseId,
    activePaneId,
    shortcuts,
    lineNumber,
    savedCrossPlatformId,
    versesRead: liveVersesRead,
    homeVerse: liveHomeVerse,
  } = useStoreState((state) => state.navigator);

  const {
    baniLength,
    liveFeed,
    autoplayDelay,
    autoplayToggle,
    intelligentSpacebar,
    akhandpatt,
    defaultPaneId,
    teleprompterFontSize,
  } = useStoreState((state) => state.userSettings);

  const {
    setActiveVerseId,
    setIsMiscSlide,
    setShabadOverview,
    setActiveShabadId,
    setVerseHistory,
    setActivePaneId,
    setShortcuts,
    setSundarGutkaBaniId,
    setCeremonyId,
    setIsCeremonyBani,
    setIsSundarGutkaBani,
  } = useStoreActions((actions) => actions.navigator);

  const isAsaDiVaar = baniType === 'bani' && Number(shabadId) === ASA_DI_VAAR_BANI_ID;

  // Scroll the list to a line Autopilot (or a controller) selected, unless the sevadaar is
  // looking around the list by hand (then only the highlight moves).
  const followToVerse = (verseId, items, behavior) => {
    const action = listScrollAction({
      autopilotLive,
      lastUserScrollAt: userScrollAtRef.current,
      now: Date.now(),
      activeIndex: items.findIndex((v) => v.verseId === verseId),
      range: visibleRangeRef.current,
    });
    if (action === 'keep') return;
    if (action === 'resume') userScrollAtRef.current = 0;
    scrollToVerse(verseId, items, virtuosoRef, isAsaDiVaar, behavior);
  };
  const markUserScroll = () => {
    userScrollAtRef.current = Date.now();
  };
  // Analytics: how many lines of this shabad were shown and how the presenter
  // moved between them, sent once when the shabad is closed or changed.
  const linesShownRef = useRef(new Set());
  const navCounterRef = useRef(createCounter('display', 'verse-navigation'));
  useEffect(() => {
    if (isProjection || shabadId === undefined || shabadId === null) return undefined;
    return () => {
      const linesShown = linesShownRef.current.size;
      if (linesShown > 0) {
        const label = baniType === 'shabad' ? shabadId : `${baniType}-${shabadId}`;
        track('display', 'shabad-session-end', label, linesShown);
      }
      navCounterRef.current.flush();
      linesShownRef.current = new Set();
    };
  }, [shabadId, baniType]);

  const updateTraversedVerse = (
    newTraversedVerse,
    verseIndex,
    crossPlatformId = null,
    rows = filteredItems,
  ) => {
    selectedPane = currentPane;
    if (isMiscSlide) {
      setIsMiscSlide(false);
    }
    if (shabadOverview) {
      setShabadOverview(null);
    }
    // Ignoring flower verse to avoid unwanted scroll during asa di vaar
    if (isFlowerVerse(newTraversedVerse, isAsaDiVaar)) {
      return;
    }
    // activePaneId is null until first focus — treat null as "this pane is live"
    const livePaneId = activePaneId || defaultPaneId || 1;
    if (livePaneId !== currentPane) {
      setActivePaneId(currentPane);
    }
    if (!isProjection) {
      linesShownRef.current.add(newTraversedVerse);
    }
    changeVerse(newTraversedVerse, verseIndex, shabadId, {
      activeVerseId,
      setActiveVerseId,
      setActiveVerse,
      activeShabadId,
      setActiveShabadId,
      setPreviousIndex,
      baniType,
      sundarGutkaBaniId,
      setSundarGutkaBaniId,
      ceremonyId,
      setCeremonyId,
      isSundarGutkaBani,
      setIsSundarGutkaBani,
      isCeremonyBani,
      setIsCeremonyBani,
    });
    udpateHistory(shabadId, newTraversedVerse, {
      verseHistory,
      setVerseHistory,
      setPaneAttributes,
      paneAttributes,
    });
    sendToBaniController(crossPlatformId, rows, newTraversedVerse, baniLength, {
      isSundarGutkaBani: baniType === 'bani',
      sundarGutkaBaniId: shabadId,
      isCeremonyBani: baniType === 'ceremony',
      ceremonyId: shabadId,
      activeShabadId: shabadId,
      paneAttributes,
    });
  };

  const updateHomeVerse = (verseIndex) => {
    changeHomeVerse(verseIndex, { paneAttributes, setPaneAttributes });
  };

  const setVerseList = (verseList) => {
    if (verseList?.length) {
      // Ceremony ranges are nested. Look up the overlay text in the same list as the rows.
      setRawVerses(baniType === 'ceremony' ? verseList.flat() : verseList);
      saveToHistory(
        shabadId,
        verseList,
        baniType,
        { verseHistory, setVerseHistory, baniLength },
        initialVerseId,
      );
      const filtered = filterRequiredVerseItems(verseList);
      loadedShabadIdRef.current = shabadId;
      loadedBaniTypeRef.current = baniType;
      setFilteredItems(filtered);
      if (isProjection || (pending.current && selectedPane !== currentPane)) return;
      // The first line, the verse the pane was opened at, or (a Bani opened at a pangti this list
      // does not hold) nothing: see utils/resume-verse.js.
      const resume = resumeVerse(filtered, paneAttributes?.activeVerse, baniType);
      if (resume) {
        if (initialVerseId === resume.verseId) updateHomeVerse(resume.index);
        updateTraversedVerse(resume.verseId, resume.index, null, filtered);
      }
    }
  };

  useEffect(() => {
    if (!shabadId) {
      setFilteredItems([]);
      setRawVerses([]);
      setActiveVerse({});
      loadedShabadIdRef.current = null;
      loadedBaniTypeRef.current = null;
      return undefined;
    }
    pending.current = null;
    let cancelled = false;
    const onLoaded = (verseList) => {
      if (!cancelled) (pending.current || setVerseList)(verseList);
    };
    if (baniType === 'shabad') {
      loadShabad(shabadId).then(onLoaded);
    } else if (baniType === 'bani') {
      loadBani(shabadId, baniLengthCols[baniLength]).then(onLoaded);
    } else if (baniType === 'ceremony') {
      loadCeremony(shabadId).then(onLoaded);
    }
    return () => {
      cancelled = true;
    };
  }, [shabadId, baniType, baniLength]);

  // A favorite or quick insert may reselect the very same line. Let the pane that
  // owns the loaded list take it live. A pending load does that in setVerseList.
  useEffect(() => {
    if (!paneAttributes.verseRequest || isProjection) return;
    if (loadedShabadIdRef.current !== shabadId || loadedBaniTypeRef.current !== baniType) {
      selectedPane = currentPane;
      pending.current = setVerseList;
      return;
    }
    const resume = resumeVerse(filteredItems, paneAttributes.activeVerse, baniType);
    if (resume) {
      updateTraversedVerse(resume.verseId, resume.index);
      followToVerse(resume.verseId, filteredItems, 'auto');
    }
  }, [paneAttributes.verseRequest]);

  // Re-opening the bani that is already loaded (from Sundar Gutka) doesn't
  // change shabadId, so nothing reloads. Restart it from the first verse here.
  // A different bani is still loading, so setVerseList handles that case.
  useEffect(() => {
    if (
      paneAttributes.baniOpenedAt &&
      baniType === 'bani' &&
      loadedShabadIdRef.current === shabadId &&
      filteredItems.length
    ) {
      updateTraversedVerse(filteredItems[0].verseId, 0);
      scrollToVerse(filteredItems[0].verseId, filteredItems, virtuosoRef, isAsaDiVaar);
    }
  }, [paneAttributes.baniOpenedAt]);

  useEffect(() => {
    if (filteredItems.length) {
      if (isProjection) {
        const liveActiveId = activeVerseId || paneAttributes?.activeVerse;
        const projectedActiveIndex = filteredItems.findIndex(
          (verse) => verse.verseId === liveActiveId,
        );
        if (projectedActiveIndex >= 0) {
          setActiveVerse({ [projectedActiveIndex]: liveActiveId });
        }
        return;
      }
      setTimeout(() => {
        scrollToVerse(initialVerseId, filteredItems, virtuosoRef, isAsaDiVaar);
      }, 100);
      const initialVerseIndex = filteredItems.findIndex(
        (verse) => verse.verseId === initialVerseId,
      );
      const activeVerseIndex = filteredItems.findIndex((verse) => verse.verseId === activeVerseId);
      if (initialVerseIndex >= 0) {
        updateHomeVerse(initialVerseIndex);
        setActiveVerse({ [activeVerseIndex]: activeVerseId });
      }
      if (
        (activeShabadId === null && sundarGutkaBaniId === null && ceremonyId === null) ||
        (initialVerseIndex >= 0 && Object.keys(activeVerse).length === 0)
      ) {
        updateTraversedVerse(initialVerseId, initialVerseIndex);
      }
    }
  }, [filteredItems, isProjection]);

  // Display 2 only. The controller list must not rerun on verse changes or it
  // scrolls back to the opening verse and resets the home verse.
  useEffect(() => {
    if (!isProjection || !filteredItems.length) return;
    const liveActiveId = activeVerseId || paneAttributes?.activeVerse;
    const projectedActiveIndex = filteredItems.findIndex((verse) => verse.verseId === liveActiveId);
    if (projectedActiveIndex >= 0) {
      setActiveVerse({ [projectedActiveIndex]: liveActiveId });
    }
  }, [isProjection, filteredItems, activeVerseId, paneAttributes?.activeVerse]);

  useEffect(() => {
    if (isProjection) return;
    // Bani/ceremony verse sync from a controller.
    // Index-based sync for bani/ceremony. The web controller and desktop load
    // the same bani/ceremony, so their verse lists share order and count — but
    // the verse *ids* live in different spaces (ceremonies carry Realm-local
    // IDs with no crossPlatformID; banis differ too), so id matching is
    // unreliable. Select purely by the 1-based line position the controller
    // sends (recorded as lineNumber).
    //
    // Deliberately NOT gated on savedCrossPlatformId: the web's verseId can
    // collide with the loaded verse's id across the two id spaces (e.g. Gur
    // Mantar: activeVerseId 2 == the clicked verse's web verseId 2), which
    // stops the handler from ever setting savedCrossPlatformId on the first
    // change — the display would then stay stuck on the opening verse. Position
    // drives it regardless. id-match remains the fallback for native (mobile)
    // controllers, which send a crossPlatformId but no line position.
    const sameList = positionItemsRef.current === filteredItems;
    positionItemsRef.current = filteredItems;
    const isPosition = baniType === 'bani' || baniType === 'ceremony';
    // savedCrossPlatformId and lineNumber belong to the last bani or ceremony
    // a controller moved through. In a shabad they point at an unrelated
    // line: opening one made the desktop jump there and send it to every
    // controller and Sangat Sync phone straight after the right line.
    if (!isPosition) return;
    const positionIndex = lineNumber != null ? lineNumber - 1 : -1;
    const hasValidPosition =
      isPosition && positionIndex >= 0 && positionIndex < filteredItems.length;
    let baniVerseIndex = -1;
    if (hasValidPosition) {
      baniVerseIndex = positionIndex;
    } else if (savedCrossPlatformId != null) {
      baniVerseIndex = filteredItems.findIndex(
        (obj) =>
          obj.crossPlatformId === savedCrossPlatformId || obj.verseId === savedCrossPlatformId,
      );
    }
    if (baniVerseIndex >= 0) {
      const matched = filteredItems[baniVerseIndex];
      // Pass `verseId` (the verse's real id), NOT `ID` (the filtered array
      // index). `activeVerseId` drives `filterOverlayVerseItems(rawVerses, …)`
      // for the projected `show-line`, which matches `obj.ID === activeVerseId`
      // — with the array index it matched nothing and projected an empty verse,
      // so the display never moved for controller-driven bani/ceremony changes.
      updateTraversedVerse(matched.verseId, baniVerseIndex);
      // Highlighting alone doesn't move the virtualized list — scroll the
      // presenter view to the matched verse so the display actually changes.
      // A line move in the list already open respects the sevadaar's own scrolling.
      if (sameList) followToVerse(matched.verseId, filteredItems);
      else scrollToVerse(matched.verseId, filteredItems, virtuosoRef, isAsaDiVaar);
    }
    // `filteredItems` is a dep so a verse that arrives after the bani finishes
    // loading (the transient `matchIdx = -1` case) is picked up on the next
    // render. Safe because a new bani clears savedCrossPlatformId to null (guard
    // above), so this never re-applies a stale verse to a freshly-loaded bani.
    // `lineNumber` is a dep so a ceremony verse change that only moves the line
    // position (same savedCrossPlatformId space) still re-resolves by position.
  }, [isProjection, savedCrossPlatformId, filteredItems, lineNumber]);

  useEffect(() => {
    const overlayVerse = filterOverlayVerseItems(rawVerses, activeVerseId);
    // Akhand Paath view: the Bani Overlay (stream) also gets the pangtis around the current
    // one, each with its translations, so it can show the pangti before above the current one.
    let akhandLines = null;
    if (akhandpatt && !isSundarGutkaBani && !isCeremonyBani && rawVerses) {
      const at = rawVerses.findIndex((obj) => obj.ID === activeVerseId);
      if (at >= 0) {
        akhandLines = [];
        for (let k = Math.max(0, at - 1); k <= Math.min(rawVerses.length - 1, at + 1); k += 1) {
          const v = rawVerses[k] && filterOverlayVerseItems(rawVerses, rawVerses[k].ID);
          if (v && v.Gurmukhi) {
            akhandLines.push({
              Gurmukhi: v.Gurmukhi,
              English: v.English || '',
              Spanish: v.Spanish || '',
              Hindi: v.Hindi || '',
              Punjabi: v.Punjabi || '',
              current: k === at,
            });
          }
        }
      }
    }
    // Only the live controller pane should drive Display 1 / Display 2.
    // Other multipane panes keep their local list but must not overwrite show-line.
    // activePaneId starts as null until the user focuses a pane — treat that as
    // the default pane so the first verse selection still reaches the viewer.
    const livePaneId = activePaneId || defaultPaneId || 1;
    const isLoadedList =
      loadedShabadIdRef.current === shabadId && loadedBaniTypeRef.current === baniType;
    const hasActiveVerse = filteredItems.some((verse) => verse.verseId === activeVerseId);
    if (
      !isMiscSlide &&
      !shabadOverview &&
      !isProjection &&
      Number(livePaneId) === Number(currentPane) &&
      isLoadedList &&
      hasActiveVerse
    ) {
      ipcRenderer.send(
        'show-line',
        JSON.stringify({
          Line: overlayVerse,
          live: liveFeed,
          activeVerseId,
          baniType,
          shabadId,
          currentPane,
          // Display 2 reads the tick marks and home icon from its pane copy, so
          // send the live pane's read verses and home line with every line.
          versesRead: paneAttributes.versesRead ? [...paneAttributes.versesRead] : [],
          homeVerse: paneAttributes.homeVerse,
          akhand: akhandLines ? { lines: akhandLines } : null,
        }),
      );
    }
    if (
      !isProjection &&
      ((isCeremonyBani && ceremonyId === paneAttributes.activeShabad) ||
        (isSundarGutkaBani && sundarGutkaBaniId === paneAttributes.activeShabad) ||
        (!isSundarGutkaBani && !isCeremonyBani && activeShabadId === paneAttributes.activeShabad))
    ) {
      if (lineNumber !== null && filteredItems[lineNumber - 1]?.verseId === activeVerseId) {
        setActiveVerse({ [lineNumber - 1]: activeVerseId });
        followToVerse(activeVerseId, filteredItems);
      }
    }
  }, [
    rawVerses,
    filteredItems,
    activeShabadId,
    activeVerseId,
    sundarGutkaBaniId,
    ceremonyId,
    isMiscSlide,
    shabadOverview,
    isProjection,
    activePaneId,
    defaultPaneId,
    currentPane,
    shabadId,
    baniType,
    // Home icon clicks change homeVerse without touching activeVerseId, so keep
    // these deps or the home/tick sync would never reach Display 2 on its own.
    paneAttributes.homeVerse,
    paneAttributes.versesRead,
    // The overlay switches to/from its Akhand Paath block with the view.
    akhandpatt,
  ]);

  // Display 2: full DOM list (no Virtuoso windowing). Scroll active row into view.
  // Virtuoso only mounts viewport rows, and bottom rows could fail to enter the
  // item-list and scroll into view. Full list fixes that.
  useEffect(() => {
    if (!isProjection || !filteredItems.length) return undefined;
    const liveActiveId = activeVerseId || paneAttributes?.activeVerse;
    if (liveActiveId == null) return undefined;
    const activeVerseIndex = filteredItems.findIndex((verse) => verse.verseId === liveActiveId);
    if (activeVerseIndex < 0) return undefined;
    setActiveVerse({ [activeVerseIndex]: liveActiveId });

    const apply = () => {
      const el = activeVerseRef.current;
      const scroller = listScrollRef.current;
      if (!scroller || !el || !scroller.clientHeight) return;
      const rowTop = el.offsetTop;
      const rowHeight = el.offsetHeight || 0;
      const viewHeight = scroller.clientHeight;
      const maxScroll = Math.max(0, scroller.scrollHeight - viewHeight);
      scroller.scrollTop = Math.min(maxScroll, Math.max(0, rowTop - (viewHeight - rowHeight) / 2));
    };

    const t1 = setTimeout(apply, 0);
    const t2 = setTimeout(apply, 50);
    const t3 = setTimeout(apply, 150);
    return () => {
      clearTimeout(t1);
      clearTimeout(t2);
      clearTimeout(t3);
    };
    // teleprompterFontSize: changing it moves every row, so centre the active one again.
  }, [
    isProjection,
    filteredItems,
    activeVerseId,
    paneAttributes?.activeVerse,
    teleprompterFontSize,
  ]);

  useEffect(() => {
    // Display 2 has no Virtuoso list. Calling scrollToIndex on the null ref
    // throws and leaves the projected list on the previous verse.
    if (isProjection) return;
    if ((activePaneId || defaultPaneId || 1) !== currentPane) return;
    // Picking another verse of the shabad that's already open (e.g. searching a
    // different line of it) changes activeVerseId without reloading the list, so
    // the list's own position (activeVerse, which the arrow keys move from) stayed
    // on the old verse. Move it as if that verse had been clicked.
    if (baniType !== 'shabad' || isSundarGutkaBani || isCeremonyBani) return;
    if (activeShabadId !== shabadId || loadedShabadIdRef.current !== shabadId) return;
    if (Object.values(activeVerse).includes(activeVerseId)) return;
    const verseIndex = filteredItems.findIndex(({ verseId }) => verseId === activeVerseId);
    if (verseIndex >= 0) {
      // Jump straight there: a smooth scroll to a far-off verse left the list on
      // the old verse for a moment after the display had already changed.
      followToVerse(activeVerseId, filteredItems, 'auto');
      updateTraversedVerse(activeVerseId, verseIndex);
    }
  }, [activeVerseId]);

  const getVerse = (direction) => {
    let verseIndex = null;
    const activeKeys = Object.keys(activeVerse);
    // Fall back to the live verse id when local highlight map is empty
    // (can happen after pane switches / projection sync) so arrow keys still work.
    if (!activeKeys.length && filteredItems.length) {
      const liveId = activeVerseId || paneAttributes?.activeVerse;
      const fallbackIndex = filteredItems.findIndex((verse) => verse.verseId === liveId);
      if (fallbackIndex >= 0) {
        activeKeys.push(String(fallbackIndex));
      } else if (direction === 'next') {
        activeKeys.push('-1');
      } else {
        activeKeys.push('0');
      }
    }
    if (direction === 'next') {
      activeKeys.forEach((activeVerseIndex) => {
        if (filteredItems.length - 1 > parseInt(activeVerseIndex, 10)) {
          let nextVerseIndex = parseInt(activeVerseIndex, 10) + 1;
          // Ignoring flower verse to avoid unwanted scroll during asa di vaar
          if (isFlowerVerse(filteredItems[nextVerseIndex]?.verseId, isAsaDiVaar)) {
            nextVerseIndex++;
          }
          if (nextVerseIndex < filteredItems.length) {
            verseIndex = nextVerseIndex;
          }
        }
      });
    } else if (direction === 'prev') {
      activeKeys.forEach((activeVerseIndex) => {
        if (parseInt(activeVerseIndex, 10) > 0) {
          let prevVerseIndex = parseInt(activeVerseIndex, 10) - 1;
          // Ignoring flower verse to avoid unwanted scroll during asa di vaar
          if (isFlowerVerse(filteredItems[prevVerseIndex]?.verseId, isAsaDiVaar)) {
            prevVerseIndex--;
          }
          if (prevVerseIndex >= 0) {
            verseIndex = prevVerseIndex;
          }
        }
      });
    }
    if (verseIndex !== null && filteredItems[verseIndex]) {
      const { verseId } = filteredItems[verseIndex];
      return { verseIndex, verseId };
    }
    return null;
  };

  useEffect(() => {
    if (isProjection) return;
    const livePaneId = activePaneId || defaultPaneId || 1;
    if (livePaneId === currentPane) {
      if (shortcuts.nextVerse) {
        const nextVerse = getVerse('next');
        if (nextVerse) {
          navCounterRef.current.add('next');
          updateTraversedVerse(nextVerse.verseId, nextVerse.verseIndex);
          scrollToVerse(nextVerse.verseId, filteredItems, virtuosoRef, isAsaDiVaar);
        } else if (akhandpatt && !isSundarGutkaBani && !isCeremonyBani) {
          setShortcuts({
            ...shortcuts,
            nextShabad: true,
            nextVerse: false,
          });
        }
        setShortcuts({
          ...shortcuts,
          nextVerse: false,
        });
      }
      if (shortcuts.prevVerse) {
        const prevVerse = getVerse('prev');
        if (prevVerse) {
          navCounterRef.current.add('prev');
          updateTraversedVerse(prevVerse.verseId, prevVerse.verseIndex);
          scrollToVerse(prevVerse.verseId, filteredItems, virtuosoRef, isAsaDiVaar);
        }
        setShortcuts({
          ...shortcuts,
          prevVerse: false,
        });
      }
      if (shortcuts.homeVerse) {
        const verse = intelligentNextVerse(filteredItems, {
          activeVerseId: paneAttributes.activeVerse,
          previousVerseIndex,
          setPreviousIndex,
          atHome,
          setHome,
          homeVerse: paneAttributes.homeVerse,
          intelligentSpacebar,
        });
        if (verse) {
          navCounterRef.current.add('space');
          updateTraversedVerse(verse.verseId, verse.verseIndex);
          scrollToVerse(verse.verseId, filteredItems, virtuosoRef, isAsaDiVaar);
        }
        setShortcuts({
          ...shortcuts,
          homeVerse: false,
        });
      }
      if (shortcuts.copyToClipboard) {
        copyToClipboard(activeVerseRef);
        setShortcuts({
          ...shortcuts,
          copyToClipboard: false,
        });
      }
    }
  }, [shortcuts]);

  useEffect(() => {
    if (isProjection) return undefined;
    const milisecondsDelay = parseInt(autoplayDelay, 10) * 1000;
    const interval = setInterval(() => {
      if (autoplayToggle) {
        setShortcuts({
          ...shortcuts,
          nextVerse: true,
        });
      }
    }, milisecondsDelay);
    return () => {
      clearInterval(interval);
    };
  }, [autoplayToggle, autoplayDelay, isProjection]);

  // A shabad's overview row sits above its lines, as its "slide 0". Banis and
  // ceremonies mix raags and writers, so they don't have one.
  const hasOverviewRow =
    baniType === 'shabad' && loadedShabadIdRef.current === shabadId && hasOverview(rawVerses);
  const overview = hasOverviewRow
    ? {
        shabadId,
        homeVerseId: (filteredItems[paneAttributes.homeVerse] || filteredItems[0])?.verseId,
        paneId: currentPane,
      }
    : null;
  // While the overview is on the display, its row is highlighted instead of
  // the line. The arrow keys still move on from that line.
  const isOverviewShown = !!overview && shabadOverview?.shabadId === shabadId && !isMiscSlide;

  const renderVerse = (index, verseObj) => {
    const { verseId, verse, english } = verseObj;
    // Display 2's pane copy isn't updated on live verse reads (only the top-level
    // scalars are), so on the projection read ticks/home from those scalars. They
    // are hydrated from the active pane on load, so a swap shows them immediately.
    const renderVersesRead = isProjection ? liveVersesRead || [] : paneAttributes.versesRead;
    const renderHomeVerse = isProjection ? liveHomeVerse : paneAttributes.homeVerse;
    return (
      <ShabadVerse
        key={verseId != null ? verseId : index}
        activeVerse={isOverviewShown ? {} : activeVerse}
        isHomeVerse={renderHomeVerse}
        lineNumber={index}
        versesRead={renderVersesRead}
        activeVerseRef={activeVerseRef}
        verse={verse}
        englishVerse={english}
        verseId={verseId}
        isFlowerVerse={isFlowerVerse(verseId, isAsaDiVaar)}
        changeHomeVerse={updateHomeVerse}
        updateTraversedVerse={(...args) => {
          navCounterRef.current.add('click');
          updateTraversedVerse(...args);
        }}
      />
    );
  };

  return (
    <div className="shabad-list">
      <div
        className="verse-block"
        ref={isProjection ? listScrollRef : undefined}
        onWheel={isProjection ? undefined : markUserScroll}
        onTouchMove={isProjection ? undefined : markUserScroll}
        onPointerDown={
          isProjection
            ? undefined
            : (e) => {
                // A press on the list's scrollbar (beyond its content width) drags it.
                if (e.nativeEvent.offsetX >= e.target.clientWidth) markUserScroll();
              }
        }
      >
        {isProjection ? (
          // Full list on Display 2 — every row is in the DOM (no Virtuoso windowing).
          // Controller keeps Virtuoso for performance; projection needs last lines reachable.
          <div
            className="shabad-list-full"
            data-testid="shabad-item-list"
            style={{ width: '100%' }}
          >
            {filteredItems.map((verseObj, index) => renderVerse(index, verseObj))}
          </div>
        ) : (
          <Virtuoso
            id={`shabad-text-${currentPane}`}
            data={filteredItems}
            ref={virtuosoRef}
            totalCount={filteredItems.length}
            context={{ overview }}
            components={{ Header: ListHeader }}
            rangeChanged={(range) => {
              visibleRangeRef.current = range;
              if (projectionSource && !isProjection) {
                ipcRenderer.send('projection-range', { paneId: currentPane, ...range });
              }
            }}
            itemContent={(index, verseObj) => renderVerse(index, verseObj)}
          />
        )}
      </div>
    </div>
  );
};

ShabadText.propTypes = {
  shabadId: PropTypes.number,
  initialVerseId: PropTypes.number,
  baniType: PropTypes.string,
  paneAttributes: PropTypes.object,
  setPaneAttributes: PropTypes.func,
  currentPane: PropTypes.number,
  isProjection: PropTypes.bool,
  projectionSource: PropTypes.bool,
};
