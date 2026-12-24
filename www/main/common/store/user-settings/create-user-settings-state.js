import { action } from 'easy-peasy';
import { convertToCamelCase } from '../../utils';
import { getControllerFontSizes } from '../../../addons/bani-controller/utils/controller-font-sizes';
import { isSyncOn, sendToSync } from '../../../addons/bani-controller/utils/sync-send';

// can we change them to import?
const fs = require('fs');

// JSON.stringify on an immer draft revokes the proxy and crashes the next dispatch.
const toPlain = (value) => {
  if (value == null || typeof value !== 'object') return value;
  try {
    return JSON.parse(JSON.stringify(value));
  } catch (err) {
    return value;
  }
};

const createUserSettingsState = (settingsSchema, savedSettings, userConfigPath) => {
  const userSettingsState = {};
  Object.keys(settingsSchema).forEach((settingKey) => {
    const stateVarName = convertToCamelCase(settingKey);
    const stateFuncName = `set${convertToCamelCase(settingKey, true)}`;
    const savedValue =
      typeof savedSettings[settingKey] === 'undefined' && settingKey === 'instructions-font-size'
        ? savedSettings['english-font-size']
        : savedSettings[settingKey];

    if (typeof savedValue === 'undefined') {
      userSettingsState[stateVarName] = settingsSchema[settingKey].initialValue;
    } else {
      userSettingsState[stateVarName] = savedValue;
    }

    userSettingsState[stateFuncName] = action((state, payload) => {
      const oldValue = toPlain(state[stateVarName]);
      const plainPayload = toPlain(payload);
      // eslint-disable-next-line no-param-reassign
      state[stateVarName] = plainPayload;
      if (global.webview) {
        global.webview.send(
          'update-viewer-setting',
          JSON.stringify({
            stateName: stateVarName,
            payload: plainPayload,
            oldValue,
            actionName: stateFuncName,
            settingType: 'userSettings',
          }),
        );
      }

      if (global.platform) {
        global.platform.ipc.send(
          'update-viewer-setting',
          JSON.stringify({
            stateName: stateVarName,
            payload: plainPayload,
            oldValue,
            actionName: stateFuncName,
            settingType: 'userSettings',
          }),
        );
      }

      // Save settings to file
      const updatedSettings = savedSettings;
      updatedSettings[settingKey] = plainPayload;
      fs.writeFileSync(userConfigPath, JSON.stringify(updatedSettings));

      // Update localStorage
      if (typeof localStorage === 'object') {
        localStorage.setItem('userSettings', JSON.stringify(updatedSettings));
      }

      // Update global object
      global.getUserSettings[stateVarName] = plainPayload;

      // Update DOM if ready
      if (document && !settingsSchema[settingKey].dontApplyClass) {
        document.body.classList.remove(`${settingKey}-${oldValue}`);
        document.body.classList.add(`${settingKey}-${plainPayload}`);
      }

      // Run the sideeffects
      if (typeof global.controller[settingKey] === 'function') {
        global.controller[settingKey](plainPayload);
      }

      const fontSizes = getControllerFontSizes(global.getUserSettings);

      if (isSyncOn()) {
        sendToSync({
          host: 'sttm-desktop',
          type: 'settings',
          settings: {
            fontSizes,
            // Followed only by a web reader who joined from the translation
            // review QR (sttm-web ignores them for a typed code).
            translationSources: {
              english: global.getUserSettings.translationEnglishSource,
              punjabi: global.getUserSettings.teekaSource,
            },
          },
        });
      }
    });
  });
  return userSettingsState;
};

export default createUserSettingsState;
