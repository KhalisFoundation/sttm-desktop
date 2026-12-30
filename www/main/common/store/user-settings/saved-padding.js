import { savedSettings, userConfigPath } from './get-saved-user-settings';

const fs = require('fs');

const PADDING_KEY = 'container-padding';
export const PADDING_MAX = 48;
export const PADDING_MIN = 0;

export const DEFAULT_PADDING = {
  left: 48,
  top: 20,
  right: 0,
  bottom: 0,
};

// The padding around the slide as it was last set. A side that isn't saved, or that isn't a
// number the padding buttons can reach, gets the default; a saved 0 is a choice like any other.
export const getSavedPadding = () => {
  const saved = savedSettings[PADDING_KEY] || {};
  const padding = {};
  Object.keys(DEFAULT_PADDING).forEach((side) => {
    const value = saved[side];
    const isUsable = Number.isFinite(value) && value >= PADDING_MIN && value <= PADDING_MAX;
    padding[side] = isUsable ? value : DEFAULT_PADDING[side];
  });
  return padding;
};

// All four sides are saved, so a later change of the defaults never moves a padding someone chose.
export const savePadding = (padding) => {
  savedSettings[PADDING_KEY] = { ...padding };
  try {
    fs.writeFileSync(userConfigPath, JSON.stringify(savedSettings));
  } catch (error) {
    // The slide still gets the padding; only remembering it failed.
    // eslint-disable-next-line no-console
    console.error('Padding could not be saved', error);
  }
};
