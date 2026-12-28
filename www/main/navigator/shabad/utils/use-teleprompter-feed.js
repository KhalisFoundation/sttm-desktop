import { useEffect } from 'react';
import { ipcRenderer } from 'electron';

import { isFlowerVerse } from '.';

const { teleprompterLines, currentRow } = require('./teleprompter-lines');

// Sends the live pane's pangtis, and which one is current, to the teleprompter page (app.js). The
// whole list only goes out when it changes, not with every pangti.
export const useTeleprompterFeed = ({ live, verses, activeVerse, activeVerseId, isAsaDiVaar }) => {
  useEffect(() => {
    if (!live) return;
    ipcRenderer.send('teleprompter-pangtis', {
      lines: teleprompterLines(verses, (verseId) => isFlowerVerse(verseId, isAsaDiVaar)),
    });
  }, [live, verses]);

  useEffect(() => {
    if (!live) return;
    ipcRenderer.send('teleprompter-current', {
      index: currentRow(verses, activeVerse, activeVerseId),
    });
  }, [live, verses, activeVerse, activeVerseId]);

  // The live pane was cleared or closed.
  useEffect(
    () => () => {
      if (live) ipcRenderer.send('teleprompter-pangtis', { lines: [] });
    },
    [live],
  );
};
