import { useEffect } from 'react';
import { ipcRenderer } from 'electron';

const PREFIX = 'webTeleprompter';

// The look of the teleprompter page (Settings > Teleprompter), sent to it (app.js) whenever it changes.
// The Vishraam Source goes with it: the Bani Overlay and Fullscreen pages take it from here too.
export const useTeleprompterPrefs = (userSettings) => {
  const prefs = { vishraamSource: userSettings.vishraamSource };
  Object.keys(userSettings)
    .filter((name) => name.startsWith(PREFIX))
    .forEach((name) => {
      const short = name.slice(PREFIX.length);
      prefs[short.charAt(0).toLowerCase() + short.slice(1)] = userSettings[name];
    });
  useEffect(() => {
    ipcRenderer.send('teleprompter-prefs', prefs);
  }, [JSON.stringify(prefs)]);
};
