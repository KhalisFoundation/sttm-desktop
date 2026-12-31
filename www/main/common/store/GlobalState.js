/* eslint-disable no-param-reassign */
import { createStore, action } from 'easy-peasy';

import { DEFAULT_OVERLAY } from '../constants';

import createUserSettingsState from './user-settings/create-user-settings-state';
import createNavigatorSettingsState from './navigator-settings/create-navigator-settings';

import { savedSettings, userConfigPath } from './user-settings/get-saved-user-settings';
import { savedOverlaySettings } from './user-settings/get-saved-overlay-settings';
import { getSavedPadding, savePadding } from './user-settings/saved-padding';

import createOverlaySettingsState from './user-settings/create-overlay-settings-state';

const { sidebar, bottomBar } = require('../../../configs/overlay.json');
const { settings } = require('../../../configs/user-settings.json');
const navigatorSettings = require('../../../configs/navigator-settings.json');

global.platform = require('../../desktop_scripts');

// The viewer windows keep their own store. Send them the sync code, which the
// translation review QR links to. The admin PIN stays here.
const sendSyncStateToViewer = (actionName, payload) => {
  const message = JSON.stringify({ payload, actionName, settingType: 'baniController' });
  if (global.platform) {
    global.platform.ipc.send('update-viewer-setting', message);
  } else if (global.webview) {
    global.webview.send('update-viewer-setting', message);
  }
};

const GlobalState = createStore({
  app: {
    overlayScreen: DEFAULT_OVERLAY,
    isListeners: false,
    userToken: '',
    // Search pane tab: false = Search, true = Voice-Follow Autopilot.
    autopilotEnabled: false,
    // A Voice-Follow session is running (shown on the Autopilot tab).
    autopilotLive: false,
    // Tester build: what the background recorder is doing with the microphone, for the
    // "Recording audio" chip ('off' | 'listening' | 'recording'; shadow/ShadowCollector.jsx).
    shadowMicState: 'off',
    setOverlayScreen: action((state, payload) => {
      state.overlayScreen = payload;
    }),
    setListeners: action((state, listenersState) => {
      state.isListeners = listenersState;
    }),
    setUserToken: action((state, payload) => {
      state.userToken = payload;
    }),
    setAutopilotEnabled: action((state, payload) => {
      state.autopilotEnabled = !!payload;
    }),
    setAutopilotLive: action((state, payload) => {
      state.autopilotLive = !!payload;
    }),
    setShadowMicState: action((state, payload) => {
      state.shadowMicState = payload || 'off';
    }),
  },
  baniController: {
    adminPin: null,
    code: null,
    isConnected: false,
    setAdminPin: action((state, adminPin) => {
      state.adminPin = adminPin;
    }),
    setCode: action((state, code) => {
      state.code = code;
      sendSyncStateToViewer('setCode', code);
    }),
    setConnection: action((state, connectionState) => {
      state.isConnected = connectionState;
    }),
  },
  navigator: createNavigatorSettingsState(navigatorSettings),
  viewerSettings: {
    containerPadding: getSavedPadding(),
    quickTools: false,
    paddingTools: false,
    setPadding: action((state, payload) => {
      // Apply locally, then push out to the other window only.
      // Sending both webview.send and ipc.send here loops forever:
      // presenter click -> controller setPadding -> ipc -> presenter
      // update-viewer-setting -> controller setPadding -> ipc ...
      // which freezes the app as soon as a padding control is clicked.
      // Do not return the immer draft.
      state.containerPadding[payload.type] = payload.value;

      const message = JSON.stringify({
        payload,
        actionName: 'setPadding',
        settingType: 'viewerSettings',
      });
      // One path to every viewer: the main process forwards update-viewer-setting to the
      // projector, Display 2 and the in-app preview (sendToViewerWindows). Sending only to the
      // preview when it exists left the sangat's projector on its old padding (text off-centre
      // after setting padding to 0). Viewers only apply it (ViewerState.setPadding), so no loop.
      if (global.platform) {
        global.platform.ipc.send('update-viewer-setting', message);
      } else if (global.webview) {
        global.webview.send('update-viewer-setting', message);
      }

      savePadding(state.containerPadding);
    }),
  },
  userSettings: createUserSettingsState(settings, savedSettings, userConfigPath),
  baniOverlay: createOverlaySettingsState(
    { ...sidebar.settings, ...bottomBar.settings },
    savedOverlaySettings,
    userConfigPath,
  ),
});

global.platform.ipc.on('update-global-setting', (_event, setting) => {
  const { settingType, actionName, payload } = JSON.parse(setting);
  GlobalState.getActions()[settingType][actionName](payload);
});

global.platform.ipc.on('get-overlay-prefs', () => {
  const overlayState = GlobalState.getState().baniOverlay;
  global.platform.ipc.send('save-overlay-settings', JSON.stringify(overlayState));
});

global.platform.ipc.on('userToken', (event, data) => {
  const currentToken = GlobalState.getState().app.userToken;
  if (data !== currentToken) {
    GlobalState.getActions().app.setUserToken(data);
  }
});

export default GlobalState;
