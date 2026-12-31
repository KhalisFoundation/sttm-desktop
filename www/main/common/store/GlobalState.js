/* eslint-disable no-param-reassign */
import { createStore, action } from 'easy-peasy';

import { DEFAULT_OVERLAY } from '../constants';
import { startsAfterDetails } from '../../addons/voice-follow/access';

import createUserSettingsState from './user-settings/create-user-settings-state';
import createNavigatorSettingsState from './navigator-settings/create-navigator-settings';

import { savedSettings, userConfigPath } from './user-settings/get-saved-user-settings';
import { savedOverlaySettings } from './user-settings/get-saved-overlay-settings';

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

// Kept by voice-follow/components/RecordingConsent.jsx.
const recordingAgreed = () => {
  try {
    return window.localStorage.getItem('vfRecordingAgreed') === '1';
  } catch (_) {
    return false;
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
    // Khalis Autopilot's sound is being recorded (opt-in, voice-follow/engine/recorder.js).
    autopilotRecordingLive: false,
    // The sevadaar agreed to the recording notice after turning the setting on (RecordingConsent.jsx).
    autopilotRecordingAgreed: recordingAgreed(),
    // Khalis Autopilot's level in this place (voice-follow/access.js).
    autopilotLevel: 'off',
    autopilotWaitlistUrl: '',
    // The details asked the first time (voice-follow/accessRequest.js): given, sent to us, approved by us.
    autopilotRequest: { filled: false, sent: false, approved: false },
    // The details were just given: Khalis Autopilot starts by itself, once, when its panel is on screen
    // (after the welcome). Kept for this app run only; VoiceFollow.jsx clears it as it starts.
    autopilotStartAsked: false,
    // The settings beside the Autopilot start screen: '' (closed) | 'main' | 'advanced' | 'details'.
    autopilotSettingsView: '',
    // Khalis Autopilot asks whether somebody is watching (voice-follow/components/presence.js):
    // '' | 'ask' | 'unanswered' | 'urgent' | 'fix'.
    autopilotPresence: '',
    setAutopilotPresence: action((state, payload) => {
      state.autopilotPresence = payload || '';
    }),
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
      state.autopilotSettingsView = '';
    }),
    setAutopilotLive: action((state, payload) => {
      state.autopilotLive = !!payload;
      if (payload) state.autopilotSettingsView = '';
    }),
    setAutopilotSettingsView: action((state, payload) => {
      state.autopilotSettingsView = payload || '';
    }),
    setAutopilotRecordingLive: action((state, payload) => {
      state.autopilotRecordingLive = !!payload;
    }),
    setAutopilotRecordingAgreed: action((state, payload) => {
      state.autopilotRecordingAgreed = !!payload;
    }),
    setAutopilotAccess: action((state, { level, waitlistUrl }) => {
      state.autopilotLevel = level;
      state.autopilotWaitlistUrl = waitlistUrl;
      // The place turned out to need more than the details: no start by itself later on.
      if (!startsAfterDetails(level)) state.autopilotStartAsked = false;
    }),
    setAutopilotStartAsked: action((state, payload) => {
      state.autopilotStartAsked = !!payload;
    }),
    setAutopilotRequest: action((state, payload) => {
      state.autopilotRequest = payload;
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
    containerPadding: {
      left: 48,
      top: 20,
      right: 0,
      bottom: 0,
    },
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
