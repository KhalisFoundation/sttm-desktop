export const udpateHistory = (
  currentShabadId,
  newTraversedVerse,
  { verseHistory, setPaneAttributes, paneAttributes },
) => {
  const existingShabadIndex = verseHistory.findIndex(
    (historyShabad) => historyShabad.shabadId === currentShabadId,
  );
  const currentHistoryObj = verseHistory[existingShabadIndex];
  if (currentHistoryObj) {
    currentHistoryObj.continueFrom = newTraversedVerse;
    const isNewRead = !currentHistoryObj.versesRead.includes(newTraversedVerse);
    if (isNewRead) {
      currentHistoryObj.versesRead = [...currentHistoryObj.versesRead, newTraversedVerse];
    }
  }
  // The list's ticks are the verses read since the shabad was opened, so add this
  // one to them. Copying the shabad's whole history in brought back every verse
  // ever read at once, and only on a never-read verse.
  const versesRead = paneAttributes.versesRead || [];
  if (paneAttributes.activeVerse !== newTraversedVerse || !versesRead.includes(newTraversedVerse)) {
    setPaneAttributes({
      activeVerse: newTraversedVerse,
      versesRead: versesRead.includes(newTraversedVerse)
        ? versesRead.slice()
        : [...versesRead, newTraversedVerse],
    });
  }
};

export const changeVerse = (
  newTraversedVerse,
  verseIndex,
  clickedShabad,
  {
    activeVerseId,
    setActiveVerseId,
    setActiveVerse,
    setActiveShabadId,
    activeShabadId,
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
  },
) => {
  switch (baniType) {
    case 'bani':
      if (clickedShabad !== sundarGutkaBaniId) {
        setSundarGutkaBaniId(clickedShabad);
        setPreviousIndex(null);
      }
      if (!isSundarGutkaBani) {
        setIsSundarGutkaBani(true);
      }
      if (isCeremonyBani) {
        setIsCeremonyBani(false);
      }
      break;
    case 'ceremony':
      if (clickedShabad !== ceremonyId) {
        setCeremonyId(clickedShabad);
        setPreviousIndex(null);
      }

      if (isSundarGutkaBani) {
        setIsSundarGutkaBani(false);
      }
      if (!isCeremonyBani) {
        setIsCeremonyBani(true);
      }
      break;
    case 'shabad':
      if (clickedShabad !== activeShabadId) {
        setActiveShabadId(clickedShabad);
        setPreviousIndex(null);
      }
      if (isSundarGutkaBani) {
        setIsSundarGutkaBani(false);
      }
      if (isCeremonyBani) {
        setIsCeremonyBani(false);
      }
      break;
    default:
      break;
  }
  setActiveVerse({ [verseIndex]: newTraversedVerse });
  if (activeVerseId !== newTraversedVerse) {
    setActiveVerseId(newTraversedVerse);
  }
};

export const sendToBaniController = (
  crossPlatformId,
  activeShabad,
  newTraversedVerse,
  baniLength,
  {
    isSundarGutkaBani,
    sundarGutkaBaniId,
    isCeremonyBani,
    ceremonyId,
    activeShabadId,
    paneAttributes,
  },
) => {
  if (window.socket !== undefined && window.socket !== null) {
    let baniVerse;
    if (!crossPlatformId) {
      baniVerse = activeShabad.find((obj) => obj.verseId === newTraversedVerse);
    }
    // The verse's 1-based position. Bani and ceremony verse ids don't share
    // a space with the web controller's (ceremony rows have Realm-local ids
    // and no crossPlatformId), so the web finds the verse by its position,
    // as the desktop does for the controller's lineCount.
    const verseIndex = activeShabad.findIndex((obj) => obj.verseId === newTraversedVerse);
    const lineCount = verseIndex >= 0 ? verseIndex + 1 : undefined;
    if (isSundarGutkaBani && sundarGutkaBaniId) {
      window.socket.emit('data', {
        host: 'sttm-desktop',
        type: 'bani',
        id: paneAttributes.activeShabad,
        shabadid: paneAttributes.activeShabad, // @deprecated
        highlight: crossPlatformId || baniVerse?.crossPlatformId,
        lineCount,
        baniLength,
        // mangalPosition,
        verseChange: false,
      });
    } else if (isCeremonyBani && ceremonyId) {
      window.socket.emit('data', {
        host: 'sttm-desktop',
        type: 'ceremony',
        id: paneAttributes.activeShabad,
        shabadid: paneAttributes.activeShabad, // @deprecated
        highlight: crossPlatformId || baniVerse?.crossPlatformId,
        lineCount,
        verseChange: false,
      });
    } else if (activeShabadId) {
      window.socket.emit('data', {
        type: 'shabad',
        host: 'sttm-desktop',
        id: paneAttributes.activeShabad,
        shabadid: paneAttributes.activeShabad, // @deprecated
        highlight: newTraversedVerse,
        homeId: paneAttributes.homeVerse,
        verseChange: false,
      });
    }
  }
};

const skipIkOnkar = (shabadVerses, index) => {
  if (shabadVerses[index]) {
    // eslint-disable-next-line no-unsafe-optional-chaining
    const { verse: gurmukhi } = shabadVerses[index]?.verse;
    const { verseId } = shabadVerses[index];
    if (verseId !== 1 && /^(<>)/gm.test(gurmukhi)) {
      return index + 1;
    }
    return index;
  }
  return 0;
};

const skipMangla = (shabadVerses, index) => {
  const gurmukhi = shabadVerses[index]?.verse;
  if (/(mhlw [\w])|(mÚ [\w])/.test(gurmukhi) || (index === 0 && /sloku/.test(gurmukhi))) {
    return skipIkOnkar(shabadVerses, index + 1);
  }
  return skipIkOnkar(shabadVerses, index);
};

export const intelligentNextVerse = (
  filteredItems,
  {
    activeVerseId,
    previousVerseIndex,
    setPreviousIndex,
    atHome,
    setHome,
    homeVerse,
    intelligentSpacebar,
  },
) => {
  const handleIntelligentSpacebar = (nextIndex, currentVerseIndex) => {
    let nextVerseIndex = nextIndex;

    if (atHome) {
      if (previousVerseIndex !== null) {
        nextVerseIndex = previousVerseIndex + 1;
        if (nextVerseIndex >= filteredItems.length) {
          nextVerseIndex = 0;
        }
      } else {
        nextVerseIndex = 0;
      }
      nextVerseIndex = skipMangla(filteredItems, nextVerseIndex);
      if (nextVerseIndex === homeVerse) {
        nextVerseIndex++;
        // The home line can be the last line: wrap to the start of the shabad
        if (nextVerseIndex >= filteredItems.length) {
          nextVerseIndex = skipMangla(filteredItems, 0);
        }
      }
      setPreviousIndex(nextVerseIndex);
      setHome(false);
    } else {
      nextVerseIndex = skipMangla(filteredItems, currentVerseIndex + 1);

      if (nextVerseIndex >= filteredItems.length) {
        nextVerseIndex = 0;
      }
      const currentVerseObj = filteredItems[currentVerseIndex];
      const nextVerseObj = filteredItems[nextVerseIndex];

      if (currentVerseObj.lineNo !== nextVerseObj.lineNo) {
        nextVerseIndex = homeVerse;
        setHome(true);
      } else {
        setPreviousIndex(nextVerseIndex);
      }
    }
    return nextVerseIndex;
  };

  if (homeVerse && filteredItems.length) {
    const currentVerseIndex = filteredItems.findIndex(({ verseId }) => verseId === activeVerseId);
    let nextVerseIndex = homeVerse;

    if (intelligentSpacebar) {
      nextVerseIndex = handleIntelligentSpacebar(nextVerseIndex, currentVerseIndex);
    }

    const nextVerse = filteredItems[nextVerseIndex];
    // No such row (e.g. a home line from History in Multi-Pane is -1): do nothing,
    // since a throw here unmounts the whole controller
    if (!nextVerse) {
      return null;
    }
    return { verseId: nextVerse.verseId, verseIndex: nextVerseIndex };
  }
  return null;
};
