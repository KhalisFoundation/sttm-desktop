import { version as appVersion } from '../../../../package.json';

export { API_ENDPOINT } from './api-urls';

export { default as globalInit } from './global-init';
export const DEFAULT_OVERLAY = 'none';
export const IS_EXPERIMENTAL_BUILD = appVersion.includes('experimental');
// STTM Data builds (data-release branch): recording only, no Voice Autopilot.
export const IS_DATA_BUILD = /-data\b/.test(appVersion);
export const nitnemBaniIds = [2, 4, 6, 9, 10, 20, 21, 23];
export const popularBaniIds = [90, 30, 31, 22];
export const ceremoniesFilter = {
  visible: [1, 3, 5],
  englishToggle: [1],
  raagmalaToggle: [5],
  raagmalaMap: { 5: 6 },
};
export const ZOOM_LINK =
  'https://support.khalisfoundation.org/en/support/solutions/articles/63000255302-how-to-use-zoom-overlay-with-sikhitothemax';
