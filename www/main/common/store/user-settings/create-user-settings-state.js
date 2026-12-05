import { action } from 'easy-peasy';
import { convertToCamelCase } from '../../utils';
import { getControllerFontSizes } from '../../../addons/bani-controller/utils/controller-font-sizes';

// can we change them to import?
const fs = require('fs');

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
      const oldValue = state[stateVarName];
      // eslint-disable-next-line no-param-reassign
      state[stateVarName] = payload;
      if (global.webview) {
        global.webview.send(
          'update-viewer-setting',
          JSON.stringify({
            stateName: stateVarName,
            payload,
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
            payload,
            oldValue,
            actionName: stateFuncName,
            settingType: 'userSettings',
          }),
        );
      }

      // Save settings to file
      const updatedSettings = savedSettings;
      updatedSettings[settingKey] = payload;
      fs.writeFileSync(userConfigPath, JSON.stringify(updatedSettings));

      // Update localStorage
      if (typeof localStorage === 'object') {
        localStorage.setItem('userSettings', JSON.stringify(updatedSettings));
      }

      // Update global object
      global.getUserSettings[stateVarName] = payload;

      // Update DOM if ready
      if (document && !settingsSchema[settingKey].dontApplyClass) {
        document.body.classList.remove(`${settingKey}-${oldValue}`);
        document.body.classList.add(`${settingKey}-${payload}`);
      }

      // Run the sideeffects
      if (typeof global.controller[settingKey] === 'function') {
        global.controller[settingKey](payload);
      }

      const fontSizes = getControllerFontSizes(global.getUserSettings);

      if (window.socket !== undefined && window.socket !== null) {
        window.socket.emit('data', {
          host: 'sttm-desktop',
          type: 'settings',
          settings: {
            fontSizes,
          },
        });
      }

      return state;
    });
  });
  return userSettingsState;
};

export default createUserSettingsState;
