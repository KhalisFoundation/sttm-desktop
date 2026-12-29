import { useEffect, useRef } from 'react';
import { ipcRenderer } from 'electron';

import { isFlowerVerse } from '.';

const { teleprompterLines, currentRow } = require('./teleprompter-lines');

// Sends the live pane's pangtis, and which one is current, to the teleprompter page (app.js). The
// whole list only goes out when it changes, not with every pangti.
export const useTeleprompterFeed = ({ live, verses, activeVerse, activeVerseId, isAsaDiVaar }) => {
  useEffect(() => {
    const lines = teleprompterLines(verses, (verseId) => isFlowerVerse(verseId, isAsaDiVaar));
    // Nothing while a Shabad loads: the page keeps the last one until the new one is there.
    if (live && lines.length) ipcRenderer.send('teleprompter-pangtis', { lines });
  }, [live, verses]);

  useEffect(() => {
    if (!live || !verses.length) return;
    ipcRenderer.send('teleprompter-current', {
      index: currentRow(verses, activeVerse, activeVerseId),
    });
  }, [live, verses, activeVerse, activeVerseId]);
};

// Empties the teleprompter page when the live pane is cleared. Not when the pane shows something
// else for a while (History, Favorites): the pangti is still on the projector then.
export const useTeleprompterClear = (paneId, activeShabad) => {
  const last = useRef({});
  useEffect(() => {
    if (last.current.paneId === paneId && last.current.activeShabad && !activeShabad) {
      ipcRenderer.send('teleprompter-pangtis', { lines: [] });
    }
    last.current = { paneId, activeShabad };
  }, [paneId, activeShabad]);
};
