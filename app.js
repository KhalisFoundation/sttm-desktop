const electron = require('electron');
const { autoUpdater } = require('electron-updater');
const log = require('electron-log');
const express = require('express');
const fs = require('fs');
const path = require('path');
const { v4: uuidv4 } = require('uuid');
const portfinder = require('portfinder');
const i18n = require('i18next');
const i18nBackend = require('i18next-node-fs-backend');
const os = require('os');
const { isIP } = require('net');
const fetch = require('node-fetch');
const remote = require('@electron/remote/main');
// eslint-disable-next-line import/no-unresolved
const aptabase = require('@aptabase/electron/main');
const Sentry = require('@sentry/electron/main');

require('dotenv').config();

remote.initialize();

const expressApp = express();
/* eslint-disable import/order */
const httpBase = require('http').Server(expressApp);
const http = require('http-shutdown')(httpBase);
const io = require('socket.io')(http);
/* eslint-enable */

const prodConfig = require('./config.prod.json');
const defaultPrefs = require('./www/configs/defaults.json');
const themes = require('./www/configs/themes.json');
const Analytics = require('./analytics');
const { styles } = require('./resetViewerStyles');

// Are we packaging for a platform's app store?
const appstore = false;
const maxChangeLogSeenCount = 5;

/* eslint-disable import/no-unresolved, import/extensions */
const Store = require('./www/js/store');
const { UPLOAD_SAS: injectedUploadSas } = require('./www/js/addons/voice-follow/shadow/config');
const {
  registerRetrievalService,
} = require('./www/js/addons/voice-follow/engine/retrieval/main-service');
const { setOpenAtLogin } = require('./www/js/common/utils/open-at-login');
const {
  savedSettingsCamelCase,
} = require('./www/js/common/store/user-settings/get-saved-user-settings');
/* eslint-enable */

const savedSettings = savedSettingsCamelCase();

const platform = os.platform();
let isUnsupportedWindow = false;
if (platform === 'win32') {
  const version = /\d+\.\d/.exec(os.release())[0];
  if (version !== '6.3' && version !== '10.0') {
    isUnsupportedWindow = true;
  }
}

// Configuring the i18n
i18n.use(i18nBackend);
i18n.init({
  backend: {
    loadPath: path.join(__dirname, './www/locales/{{lng}}.json'),
    jsonIndent: 2,
  },
  fallbackLng: 'en',
});

expressApp.use(express.static(path.join(__dirname, 'www', 'obs')));

const {
  app,
  webContents,
  BrowserWindow,
  dialog,
  ipcMain,
  safeStorage,
  globalShortcut,
  systemPreferences,
  shell,
} = electron;

const store = new Store({
  configName: 'user-preferences',
  defaults: defaultPrefs,
});

const appVersion = app.getVersion();

const overlayCast = true;

// Reset to default theme if theme not found
function trackApp(category, action, label, value) {
  if (!global.analytics) return;
  global.analytics.trackEvent({ category, action, label, value });
}

const currentTheme = themes.find((theme) => theme.key === store.getUserPref('app.theme'));
if (currentTheme === undefined) {
  store.setUserPref('app.theme', themes[0].key);
}

let mainWindow;
const voiceFollowRetrieval = registerRetrievalService({
  ipcMain,
  userData: app.getPath('userData'),
  isAllowed: (sender) =>
    !!mainWindow && !mainWindow.isDestroyed() && sender === mainWindow.webContents,
});
// Window lifecycle lines go to main.log and to the Voice Autopilot errors.log, which uploads
// with the session data, so a closed window in the field can be explained from the dashboard.
let quitRequested = false;
app.on('before-quit', () => {
  quitRequested = true;
});
const lifeLog = (line) => {
  log.warn(`[lifecycle] ${line}`);
  try {
    const dir = path.join(app.getPath('userData'), 'voice-follow', 'shadow');
    fs.mkdirSync(dir, { recursive: true });
    fs.appendFileSync(path.join(dir, 'errors.log'), `${new Date().toISOString()} ${line}\n`);
  } catch (_) {
    /* never let logging break the app */
  }
};

app.once('will-quit', () => {
  voiceFollowRetrieval.dispose().catch(() => {});
});
// Tester build: hold the quit up to 20 s to upload the session that just ended.
// Anything going wrong here must never stop the app from quitting.
let shadowFlushed = false;
app.on('will-quit', (e) => {
  if (shadowFlushed) return;
  shadowFlushed = true;
  // Voice Autopilot recording turned off in Settings: no audio is uploaded, not even at quit;
  // only the usage log (no audio, no heard words), and nothing at all with "Collect statistics"
  // off or STTM Data recording on. (Read fresh: the sevadaar may have switched it during this run.)
  let audio = true;
  try {
    const st = savedSettingsCamelCase();
    if (st.shadowRecording === false) {
      if (st.statistics === false || st.dataRecording === true) return;
      audio = false;
    }
  } catch (_) {
    /* unreadable settings: fall through to the usual flush */
  }
  e.preventDefault();
  // The windows are gone while the session uploads: let a relaunch start normally (not find us).
  app.releaseSingleInstanceLock();
  try {
    // eslint-disable-next-line global-require
    const shadowUploader = require('./www/js/addons/voice-follow/shadow/uploader');
    // The second quit must come on a later turn of the event loop: a quit issued while
    // this will-quit is still being dispatched (nothing left to upload resolves at once)
    // is swallowed and the app stays open with no window. Whatever happens, exit.
    const quitAgain = () => setTimeout(() => app.quit(), 50);
    const hardExit = setTimeout(() => app.exit(0), 30000);
    shadowUploader
      .flush(path.join(app.getPath('userData'), 'voice-follow', 'shadow'), 20000, { audio })
      .catch(() => {})
      .finally(() => {
        clearTimeout(hardExit);
        quitAgain();
      });
  } catch (_) {
    setTimeout(() => app.quit(), 50);
  }
});
let viewerWindow = false;
let projectionWindow = false;
/** Embedded controller <webview> (in-app preview) — kept separate from external BrowserWindows */
let embeddedViewerWebContents = null;
let projectionViewport = null;
let projectionRange = null;
/** WebContents of a Display 2 window that has loaded but is not yet projectionWindow. */
let pendingProjectionWebContents = null;
/** @type {{ channel: string, data: any } | null} Last IPC payload for classic Display 1 restore after recreate */
let lastPresenterIpc = null;
/** Pinned external display ids — never reassigned from getAllDisplays() order alone */
let pinnedPresenterDisplayId = null;
let pinnedProjectionDisplayId = null;
let startChangelogOpenTimer;
let endChangelogOpenTimer;

// STTM Data recordings (Record / Stop): one folder each, uploaded to Azure under sttm-data/ by
// the renderer (data-recording/azure-upload.js). Kept in userData so the installed app can
// always write them; a recording is deleted locally once it is uploaded.
const recordingsDir = path.join(app.getPath('userData'), 'recordings');
const RECORDING_KINDS = ['kirtan', 'paath', 'sung_bani', 'akhand_kirtan', 'katha', 'other'];
const RECORDING_VISIBILITY = ['public', 'private'];
const RECORDING_CONSENT_VERSION = 3;
let isRecording = false;
let recordingStartTime = null;
let recordingSessionId = null;
let recordingSessionDir = null;
let recordingEvents = [];
let recordingKind = 'kirtan';
let recordingVisibility = 'private';
// Kind of input, inferred from its name in the Record card (RecordingControls.jsx micKind).
const MIC_SOURCES = ['mixer', 'laptop', 'webcam', 'phone', 'bluetooth', 'virtual', 'other'];
let recordingMic = null; // { source, label } of the input recorded from

const uploadKeyOk = () => Boolean(injectedUploadSas && !injectedUploadSas.startsWith('__'));

function recordingPrefs() {
  const consent = store.get('recording.consent') || null;
  return {
    gurdwaraName: store.get('recording.gurdwaraName') || '',
    uploadsAvailable: uploadKeyOk(),
    consentGiven: Boolean(consent && consent.version === RECORDING_CONSENT_VERSION),
    consentVersion: RECORDING_CONSENT_VERSION,
    recordingsDir,
  };
}

function trackRecording(action, fields = {}) {
  if (!global.analytics) return;
  const { gurdwaraName } = recordingPrefs();
  global.analytics.trackEvent({
    category: 'recording',
    action,
    label: gurdwaraName || '',
    value: fields.value == null ? '' : String(fields.value),
  });
}

function recordingReady() {
  const prefs = recordingPrefs();
  // No upload token (a local build): recordings are still made and kept in userData/recordings.
  return prefs.consentGiven; // the Gurdwara Sahib name is optional
}

// Written at Stop, next to the WAV the renderer saves into <dir>/audio/: the verses the sevadaar
// showed (human.jsonl, the shadow format the uploader reads) and the session's metadata.
function writeRecordingFiles() {
  fs.mkdirSync(recordingSessionDir, { recursive: true });
  const human = recordingEvents
    .map((e) => JSON.stringify({ t: e.t, verseId: e.verseId }))
    .join('\n');
  fs.writeFileSync(path.join(recordingSessionDir, 'human.jsonl'), human ? `${human}\n` : '');
  fs.writeFileSync(
    path.join(recordingSessionDir, 'session.json'),
    JSON.stringify(
      {
        source: 'sttm-data', // the STTM Data initiative (not the Shadower or Autopilot)
        sourceVersion: 1,
        id: path.basename(recordingSessionDir),
        kind: recordingKind,
        visibility: recordingVisibility,
        mic: recordingMic,
        tester: { gurdwara: recordingPrefs().gurdwaraName },
        consent: store.get('recording.consent') || null,
        startedAt: new Date(recordingStartTime).toISOString(),
        durationS: (Date.now() - recordingStartTime) / 1000,
        appVersion: app.getVersion(),
        platform: process.platform,
      },
      null,
      1,
    ),
  );
}

function toggleRecording(payload = {}) {
  if (!recordingReady()) return;

  if (!isRecording) {
    isRecording = true;
    recordingStartTime = Date.now();
    recordingSessionId = new Date(recordingStartTime).toISOString().replace(/[:.]/g, '-');
    recordingSessionDir = path.join(recordingsDir, recordingSessionId);
    fs.mkdirSync(recordingSessionDir, { recursive: true });
    recordingEvents = [];
    recordingKind = RECORDING_KINDS.includes(payload.kind) ? payload.kind : 'kirtan';
    recordingVisibility = RECORDING_VISIBILITY.includes(payload.visibility)
      ? payload.visibility
      : 'private'; // unmarked is never treated as public
    recordingMic = {
      source: MIC_SOURCES.includes(payload.mic) ? payload.mic : null,
      label: typeof payload.micLabel === 'string' ? payload.micLabel.slice(0, 120) : '',
    };
    trackRecording('recording-started', { value: `${recordingKind}/${recordingVisibility}` });
  } else {
    isRecording = false;
    writeRecordingFiles();
    trackRecording('recording-stopped');
  }

  const state = {
    isRecording,
    sessionId: recordingSessionId,
    folderPath: recordingSessionDir,
    kind: recordingKind,
    visibility: recordingVisibility,
    startedAt: recordingStartTime,
  };
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('recording-toggle', state);
  }
  if (viewerWindow && !viewerWindow.isDestroyed()) {
    viewerWindow.webContents.send('recording-state', isRecording);
  }
}

app.setAsDefaultProtocolClient('sttm-desktop');

// Initialize Aptabase with key from appropriate source
let aptabaseKey;
let sentryDsn;
if (process.env.NODE_ENV === 'development') {
  aptabaseKey = process.env.APTABASE_KEY;
  sentryDsn = process.env.SENTRY_DSN;
} else {
  try {
    aptabaseKey = prodConfig.APTABASE_KEY;
    sentryDsn = prodConfig.SENTRY_DSN;
  } catch (error) {
    console.error('Failed to load production config:', error);
  }
}

if (aptabaseKey) {
  aptabase.initialize(aptabaseKey);
}

if (sentryDsn) {
  Sentry.init({
    dsn: sentryDsn,
  });
}

if (process.argv.length >= 2) {
  app.setAsDefaultProtocolClient('sttm-desktop', process.execPath, [path.resolve(process.argv[1])]);
}

const secondaryWindows = {
  changelogWindow: {
    obj: false,
    url: `file://${__dirname}/www/changelog.html`,
    onClose: () => {
      const count = store.get('changelog-seen-count');
      endChangelogOpenTimer = new Date().getTime();
      store.set('changelog-seen', appVersion);
      store.set('changelog-seen-count', count + 1);
      global.analytics.trackEvent({
        category: 'changelog',
        action: 'closed',
        label: 'changelog',
        value: (endChangelogOpenTimer - startChangelogOpenTimer) / 1000.0,
      });
    },
    show: () => {
      startChangelogOpenTimer = new Date().getTime();
    },
  },
  helpWindow: {
    obj: false,
    url: `file://${__dirname}/www/help.html`,
  },
  overlayWindow: {
    obj: false,
    url: `file://${__dirname}/www/overlay.html`,
  },
  shortcutLegend: {
    obj: false,
    url: `file://${__dirname}/www/legend.html`,
  },
};
let manualUpdate = false;
// "Update now" in the Voice Autopilot gear: the sevadaar asked for the newest version, so the
// update is installed as soon as its download ends, without the dialog.
let updateNow = false;
let updateDownloaded = false;
const sendUpdateNow = (state, extra = {}) => {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('update-now:status', { state, ...extra });
  }
};
let lastLine;

function openSecondaryWindow(windowName) {
  if (windowName === 'overlayWindow') {
    trackApp('overlay', 'overlay-open');
  }
  const window = secondaryWindows[windowName];
  const openWindow = BrowserWindow.getAllWindows().filter((item) => item.getURL() === window.url);
  if (openWindow.length > 0) {
    openWindow[0].show();
  } else {
    window.obj = new BrowserWindow({
      width: 1366,
      height: 768,
      show: false,
      webPreferences: {
        nodeIntegration: true,
        enableRemoteModule: true,
        contextIsolation: false,
        webviewTag: true,
        nodeIntegrationInSubFrames: true,
        nodeIntegrationInWorker: true,
        media: true,
      },
    });
    remote.enable(window.obj.webContents);
    window.obj.setMenu(null);
    window.obj.webContents.on('did-finish-load', () => {
      window.obj.show();
      window.obj.focus();
      if (window.show) {
        window.show();
      }
      if (window.focus) {
        window.focus();
      }
    });
    window.obj.loadURL(window.url);

    window.obj.on('close', () => {
      window.obj = false;
      if (window.onClose) {
        window.onClose();
      }
    });
  }
}

autoUpdater.logger = log;
autoUpdater.logger.transports.file.level = 'info';

expressApp.post('/api/bani-control', express.json(), (req, res) => {
  const data = req.body;

  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('bani-controller-data', data);
  }

  res.json({ success: true });
});

const controlApi = express.Router();
const pendingControls = new Map();

ipcMain.on('control-api:reply', (event, id, result) => {
  const pending = pendingControls.get(id);
  if (pending && pending.sender === event.sender) pending.finish(result);
});

controlApi.use((req, res, next) => {
  res.set('Cache-Control', 'no-store');
  if (savedSettingsCamelCase().networkControlApi !== true) {
    return res.status(404).json({ error: 'Control API is disabled' });
  }
  const host = /^(\[[^\]]+\]|[^:]+)(?::\d+)?$/.exec(req.get('host') || '')?.[1];
  const validHost = host && (host.toLowerCase() === 'localhost' || isIP(host.replace(/^\[|\]$/g, '')));
  if (!validHost || req.get('origin')) {
    return res.status(403).json({ error: 'Use an HTTP client with the STTM IP address or localhost' });
  }
  return next();
});

const sendControl = (res, channel, value) => {
  const sender = mainWindow && !mainWindow.isDestroyed() && mainWindow.webContents;
  if (!sender || sender.isDestroyed() || sender.isLoadingMainFrame()) {
    return res.status(503).json({ error: 'STTM controls are unavailable' });
  }
  const id = uuidv4();
  const cleanup = () => {
    clearTimeout(timeout);
    pendingControls.delete(id);
  };
  const finish = ({ status, body }) => {
    cleanup();
    res.status(status).json(body);
  };
  const timeout = setTimeout(() => {
    finish({ status: 504, body: { error: 'STTM controls did not respond' } });
  }, 3000);
  pendingControls.set(id, { sender, finish });
  res.once('close', cleanup);
  try {
    sender.send(channel, id, value);
  } catch (error) {
    finish({ status: 503, body: { error: 'STTM controls are unavailable' } });
  }
  return undefined;
};

const parseControlJson = express.json({ limit: '1kb' });
controlApi.get('/autopilot', (req, res) => sendControl(res, 'control-api:autopilot'));
controlApi.put('/autopilot', parseControlJson, (req, res) => {
  if (typeof req.body?.enabled !== 'boolean') {
    return res.status(400).json({ error: 'Expected a JSON boolean in enabled' });
  }
  return sendControl(res, 'control-api:autopilot', req.body.enabled);
});
controlApi.put('/display', parseControlJson, (req, res) => {
  if (!['vaheguru', 'blank'].includes(req.body?.slide)) {
    return res.status(400).json({ error: 'Expected slide to be vaheguru or blank' });
  }
  return sendControl(res, 'control-api:display', req.body.slide);
});
controlApi.use((error, req, res, next) => {
  if (error.type === 'entity.parse.failed') {
    return res.status(400).json({ error: 'Invalid JSON' });
  }
  if (error.type === 'entity.too.large') {
    return res.status(413).json({ error: 'Request body is too large' });
  }
  return next(error);
});
expressApp.use('/api', controlApi);

// autoUpdater events
autoUpdater.on('checking-for-update', () => {
  if (!isUnsupportedWindow) {
    mainWindow.webContents.send('checking-for-update');
  }
});
autoUpdater.on('update-available', () => {
  if (!isUnsupportedWindow) {
    mainWindow.webContents.send('update-available');
    if (updateNow) sendUpdateNow('downloading', { percent: 0 });
  }
});
autoUpdater.on('download-progress', (progress) => {
  if (updateNow) {
    sendUpdateNow('downloading', { percent: Math.round((progress && progress.percent) || 0) });
  }
});
autoUpdater.on('update-not-available', () => {
  if (!isUnsupportedWindow) {
    mainWindow.webContents.send('update-not-available');
    if (updateNow) {
      updateNow = false;
      sendUpdateNow('latest');
    }
    if (manualUpdate) {
      dialog.showMessageBox({
        type: 'info',
        buttons: [i18n.t('OK')],
        defaultId: 0,
        title: i18n.t('NO_UPDATE_AVAILABLE'),
        message: i18n.t('NO_UPDATE_AVAILABLE'),
        detail: i18n.t('LATEST_VERSION', { appVersion }),
      });
    }
  }
});
autoUpdater.on('update-downloaded', () => {
  updateDownloaded = true;
  if (!isUnsupportedWindow) {
    mainWindow.webContents.send('update-downloaded');
    if (updateNow) {
      sendUpdateNow('installing');
      autoUpdater.quitAndInstall();
      return;
    }
    trackApp('menu', 'update-dialog', 'shown');
    dialog
      .showMessageBox({
        type: 'info',
        buttons: [i18n.t('DISMISS'), i18n.t('INSTALL_N_RESTART')],
        defaultId: 1,
        title: i18n.t('UPDATE_AVAILABLE'),
        message: i18n.t('UPDATE_AVAILABLE'),
        detail: i18n.t('UPDATE_DOWNLOADED'),
        cancelId: 0,
      })
      .then(({ response }) => {
        const install = response === 1 || response === '1';
        trackApp('menu', 'update-dialog', install ? 'install' : 'later');
        if (install) {
          autoUpdater.quitAndInstall();
        }
        global.analytics.trackEvent({
          category: 'menu',
          action: 'install-restart',
          label: 'from-update-dialog',
          value: response,
        });
      });
  }
});
autoUpdater.on('error', () => {
  if (updateNow) {
    updateNow = false;
    sendUpdateNow('error');
  }
  if (!isUnsupportedWindow) {
    if (manualUpdate) {
      dialog.showMessageBox({
        type: 'error',
        buttons: [i18n.t('OK')],
        defaultId: 0,
        title: i18n.t('SOMETHING_WENT_WRONG_UPDATE_TITLE'),
        message: i18n.t('SOMETHING_WENT_WRONG_UPDATE_BODY'),
        detail: i18n.t('CURRENT_VERSION', { appVersion }),
      });
    }
  }
});

function checkForUpdates(manual = false) {
  if (process.env.NODE_ENV !== 'development') {
    if (manual) {
      manualUpdate = true;
    }
    if (!isUnsupportedWindow) {
      autoUpdater.checkForUpdatesAndNotify();
    }
  }
}

function saveToken(token) {
  if (!safeStorage.isEncryptionAvailable()) {
    throw new Error('Encryption is not available on this system');
  }
  const userDataPath = app.getPath('userData');
  const encryptedToken = safeStorage.encryptString(token);
  const tokenPath = path.join(userDataPath, 'userToken.enc');
  fs.writeFileSync(tokenPath, encryptedToken);
}

function retrieveToken() {
  const userDataPath = app.getPath('userData');
  const tokenPath = path.join(userDataPath, 'userToken.enc');

  if (!fs.existsSync(tokenPath)) return null;
  // A saved token this build cannot read (safe storage unavailable, or the token was written by
  // a differently signed build) means logged out, never a crash.
  try {
    if (!safeStorage.isEncryptionAvailable()) {
      log.warn('safe storage is not available: the saved login token cannot be read');
      return null;
    }
    return safeStorage.decryptString(fs.readFileSync(tokenPath));
  } catch (err) {
    log.warn(`the saved login token could not be read: ${err.message}`);
    return null;
  }
}

function deleteToken() {
  const userDataPath = app.getPath('userData');
  const tokenPath = path.join(userDataPath, 'userToken.enc');
  fs.unlink(tokenPath, () => {
    // eslint-disable-next-line no-console
    console.log('token deleted');
  });
}

let display2Connected = false;

function trackDisplay(action) {
  if (!global.analytics) return;
  global.analytics.trackEvent({
    category: 'display',
    action,
    label: '',
    value: '',
  });
}

function getExternalDisplays() {
  const primaryDisplayId = electron.screen.getPrimaryDisplay().id;
  return electron.screen.getAllDisplays().filter((display) => display.id !== primaryDisplayId);
}

function trackDisplay2Connection() {
  const connected = getExternalDisplays().length >= 2;
  if (connected === display2Connected) return;
  display2Connected = connected;
  trackDisplay(connected ? 'display-2-connected' : 'display-2-disconnected');
}

/** Stable sort so first-time bootstrap is deterministic, not API enumeration order. */
function sortDisplaysStable(displays) {
  return displays.slice().sort((a, b) => {
    if (a.bounds.x !== b.bounds.x) return a.bounds.x - b.bounds.x;
    if (a.bounds.y !== b.bounds.y) return a.bounds.y - b.bounds.y;
    return a.id - b.id;
  });
}

/**
 * Display 1 (classic slide) = one external, pinned by id.
 * Display 2 (teleprompter) = optional second external, pinned by id.
 * Controller stays on OS primary. Never thrash on getAllDisplays() index.
 */
function resolveDisplayRoles() {
  const externals = sortDisplaysStable(getExternalDisplays());
  const byId = new Map(externals.map((display) => [display.id, display]));

  let presenterDisplay = null;
  if (pinnedPresenterDisplayId != null && byId.has(pinnedPresenterDisplayId)) {
    presenterDisplay = byId.get(pinnedPresenterDisplayId);
  } else if (
    viewerWindow &&
    !viewerWindow.isDestroyed() &&
    viewerWindow.displayId != null &&
    byId.has(viewerWindow.displayId)
  ) {
    presenterDisplay = byId.get(viewerWindow.displayId);
    pinnedPresenterDisplayId = presenterDisplay.id;
  } else if (externals.length > 0) {
    [presenterDisplay] = externals;
    pinnedPresenterDisplayId = presenterDisplay.id;
  } else {
    pinnedPresenterDisplayId = null;
  }

  const remaining = externals.filter(
    (display) => !presenterDisplay || display.id !== presenterDisplay.id,
  );
  const remainingById = new Map(remaining.map((display) => [display.id, display]));

  let projectionDisplay = null;
  if (pinnedProjectionDisplayId != null && remainingById.has(pinnedProjectionDisplayId)) {
    projectionDisplay = remainingById.get(pinnedProjectionDisplayId);
  } else if (
    projectionWindow &&
    !projectionWindow.isDestroyed() &&
    projectionWindow.displayId != null &&
    remainingById.has(projectionWindow.displayId)
  ) {
    projectionDisplay = remainingById.get(projectionWindow.displayId);
    pinnedProjectionDisplayId = projectionDisplay.id;
  } else if (remaining.length > 0) {
    [projectionDisplay] = remaining;
    pinnedProjectionDisplayId = projectionDisplay.id;
  } else {
    pinnedProjectionDisplayId = null;
  }

  if (presenterDisplay) {
    pinnedPresenterDisplayId = presenterDisplay.id;
  }
  if (projectionDisplay) {
    pinnedProjectionDisplayId = projectionDisplay.id;
  } else {
    pinnedProjectionDisplayId = null;
  }

  return { presenterDisplay, projectionDisplay };
}

/**
 * Same cover as upstream STTM desktop dev createViewer (D1 golden, no menu):
 * show → setFullScreen(true) → focus controller.
 * setBounds first so dual-external windows land on the correct display.
 */
function presentOnExternalDisplay(browserWindow, display) {
  if (!browserWindow || browserWindow.isDestroyed() || !display) return;
  const { x, y, width, height } = display.bounds;
  try {
    browserWindow.setBounds({ x, y, width, height }, false);
    browserWindow.show();
    browserWindow.setFullScreen(true);
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.focus();
    }
  } catch (err) {
    log.error(`[display] presentOnExternalDisplay failed: ${err.message}`);
  }
}

/** Display 2 — identical fullscreen path as Display 1. */
function coverProjectionDisplay(browserWindow, display) {
  presentOnExternalDisplay(browserWindow, display);
}

// Pending placement timer per window, so a new move cancels the previous one
const placeDisplayTimers = new WeakMap();

function placeWindowOnDisplay(browserWindow, display) {
  if (!browserWindow || browserWindow.isDestroyed() || !display) return;

  clearTimeout(placeDisplayTimers.get(browserWindow));
  placeDisplayTimers.delete(browserWindow);

  const isProjection = browserWindow === projectionWindow;
  let label = 'window';
  if (browserWindow === viewerWindow) {
    label = 'presenter';
  } else if (isProjection) {
    label = 'projection';
  }
  const { x, y, width, height } = display.bounds;
  const targetId = display.id;
  // eslint-disable-next-line no-param-reassign
  browserWindow.displayId = targetId;

  // Exit any FS mode so bounds can change, then re-apply the right cover.
  try {
    if (
      typeof browserWindow.setSimpleFullScreen === 'function' &&
      browserWindow.isSimpleFullScreen()
    ) {
      browserWindow.setSimpleFullScreen(false);
    }
    if (browserWindow.isFullScreen()) {
      browserWindow.setFullScreen(false);
    }
    browserWindow.setAlwaysOnTop(false);
  } catch (err) {
    log.warn(`[display] ${label} pre-move exit failed: ${err.message}`);
  }

  const placeTimer = setTimeout(() => {
    placeDisplayTimers.delete(browserWindow);
    if (browserWindow.isDestroyed()) return;
    if (isProjection) {
      coverProjectionDisplay(browserWindow, display);
    } else {
      presentOnExternalDisplay(browserWindow, display);
    }
    // eslint-disable-next-line no-param-reassign
    browserWindow.displayId = targetId;
    const bounds = browserWindow.getBounds();
    const onTarget =
      Math.abs(bounds.x - x) < 80 &&
      Math.abs(bounds.y - y) < 80 &&
      Math.abs(bounds.width - width) < 80;
    log.info(
      `[display] ${label} → id=${targetId} target=(${x},${y} ${width}x${height}) ` +
        `actual=(${bounds.x},${bounds.y} ${bounds.width}x${bounds.height}) ok=${onTarget}`,
    );
    if (!onTarget) {
      setTimeout(() => {
        if (browserWindow.isDestroyed()) return;
        if (isProjection) {
          coverProjectionDisplay(browserWindow, display);
        } else {
          presentOnExternalDisplay(browserWindow, display);
        }
        const retry = browserWindow.getBounds();
        log.info(
          `[display] ${label} retry actual=(${retry.x},${retry.y} ${retry.width}x${retry.height})`,
        );
      }, 100);
    }
  }, 50);
  placeDisplayTimers.set(browserWindow, placeTimer);
}

function replayLastPresenterIpc(targetWindow) {
  if (!targetWindow || targetWindow.isDestroyed() || !lastPresenterIpc) return;
  targetWindow.webContents.send(lastPresenterIpc.channel, lastPresenterIpc.data);
}

function sendToViewerWindows(channel, ...args) {
  [viewerWindow, projectionWindow].forEach((window) => {
    if (window && !window.isDestroyed()) window.webContents.send(channel, ...args);
  });
  // Always keep the in-app controller preview in sync (single-monitor / Presentation).
  if (embeddedViewerWebContents && !embeddedViewerWebContents.isDestroyed()) {
    try {
      embeddedViewerWebContents.send(channel, ...args);
    } catch (err) {
      log.warn(`[preview] Failed to send ${channel} to embedded webview: ${err.message}`);
    }
  }
}

function showChangelog() {
  // Experimental builds don't have changelog entries of their own
  if (appVersion.includes('experimental')) {
    return false;
  }

  const lastSeen = store.get('changelog-seen');
  const lastSeenCount = store.get('changelog-seen-count');
  const { limitChangeLog } = savedSettings;

  return lastSeen !== appVersion || (lastSeenCount < maxChangeLogSeenCount && !limitChangeLog);
}

function createViewer(ipcData, display) {
  if (viewerWindow && !viewerWindow.isDestroyed()) return;
  const targetDisplay = display || resolveDisplayRoles().presenterDisplay;
  if (!targetDisplay) return;

  if (ipcData && ipcData.send) {
    lastPresenterIpc = { channel: ipcData.send, data: ipcData.data };
  }

  const presenterWindow = new BrowserWindow({
    width: targetDisplay.size.width,
    height: targetDisplay.size.height,
    x: targetDisplay.bounds.x,
    y: targetDisplay.bounds.y,
    autoHideMenuBar: true,
    show: false,
    titleBarStyle: 'hidden',
    frame: false,
    backgroundColor: '#000000',
    webPreferences: {
      nodeIntegration: true,
      enableRemoteModule: true,
      contextIsolation: false,
      webviewTag: true,
      nodeIntegrationInSubFrames: true,
      nodeIntegrationInWorker: true,
      media: true,
    },
  });
  viewerWindow = presenterWindow;
  presenterWindow.displayId = targetDisplay.id;
  pinnedPresenterDisplayId = targetDisplay.id;
  // Do NOT assign global.webview here. That ref is reserved for the controller's
  // embedded <webview> (set in ViewerContent). Overwriting it with the external
  // BrowserWindow breaks in-app preview updates (update-viewer-setting).
  presenterWindow.loadURL(`file://${__dirname}/www/viewer.html`);
  remote.enable(presenterWindow.webContents);
  // Upstream dev golden: insertCSS → show → focus → setFullScreen(true) → IPC
  presenterWindow.webContents.on('did-finish-load', () => {
    presenterWindow.webContents.insertCSS(styles);
    presenterWindow.show();
    const [width, height] = presenterWindow.getSize();
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('external-display', JSON.stringify({ width, height }));
      mainWindow.focus();
      if (showChangelog() && secondaryWindows.changelogWindow.obj) {
        secondaryWindows.changelogWindow.obj.focus();
      }
    }
    presenterWindow.setFullScreen(true);

    presenterWindow.webContents.send('wc-webview-enabled');
    presenterWindow.webContents.send('update-settings');

    if (ipcData) {
      presenterWindow.webContents.send(ipcData.send, ipcData.data);
    } else {
      replayLastPresenterIpc(presenterWindow);
    }
    // ShabadDeck renders from the store, not from show-line, and a swap starts it
    // empty. Pull the current snapshot so the line + read ticks + home show at
    // once instead of only after the next line change.
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('projection-state-request');
    }
  });
  presenterWindow.on('enter-full-screen', () => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.focus();
      if (showChangelog() && secondaryWindows.changelogWindow.obj) {
        secondaryWindows.changelogWindow.obj.focus();
      }
    }
  });
  presenterWindow.on('closed', () => {
    if (viewerWindow === presenterWindow) {
      viewerWindow = false;
      // Keep global.webview — it points at the controller embedded preview, not this window.
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send('remove-external-display');
      }
    }
  });
  presenterWindow.on('resize', () => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      const [width, height] = presenterWindow.getSize();
      mainWindow.webContents.send('external-display', JSON.stringify({ width, height }));
    }
  });
}

function createProjection(display) {
  if (!display || (projectionWindow && !projectionWindow.isDestroyed())) return;

  const paneWindow = new BrowserWindow({
    width: display.size.width,
    height: display.size.height,
    x: display.bounds.x,
    y: display.bounds.y,
    autoHideMenuBar: true,
    show: false,
    // Match createViewer (Display 1) so native FS covers menu bar the same way.
    titleBarStyle: 'hidden',
    frame: false,
    backgroundColor: '#000000',
    webPreferences: {
      nodeIntegration: true,
      enableRemoteModule: true,
      contextIsolation: false,
      webviewTag: true,
      nodeIntegrationInSubFrames: true,
      nodeIntegrationInWorker: true,
      media: true,
    },
  });
  projectionWindow = paneWindow;
  paneWindow.displayId = display.id;
  pinnedProjectionDisplayId = display.id;
  paneWindow.loadURL(`file://${__dirname}/www/viewer.html?paneProjection=1`);
  // Keep a reference: paneWindow.webContents can't be read once the window is destroyed
  const paneWebContents = paneWindow.webContents;
  pendingProjectionWebContents = paneWebContents;
  remote.enable(paneWindow.webContents);
  paneWindow.webContents.on('did-fail-load', (_event, code, description, url) => {
    log.error(`[projection] Load failed (${code}): ${description} ${url}`);
  });
  paneWindow.webContents.on('render-process-gone', (_event, details) => {
    log.error(`[projection] Renderer exited: ${details.reason} ${details.exitCode}`);
  });
  paneWindow.webContents.on('did-finish-load', () => {
    // Same golden path as createViewer / upstream D1 (no menu).
    paneWindow.webContents.insertCSS(styles);
    paneWindow.show();
    paneWindow.setFullScreen(true);
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.focus();
    }
    paneWindow.webContents.send('wc-webview-enabled');
    // Recreate (swap) starts with an empty viewer store. Ask the controller for
    // the current shabad/pane snapshot so Display 2 is not a blank white screen.
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('projection-state-request');
    }
  });
  paneWindow.on('enter-full-screen', () => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.focus();
    }
  });
  paneWindow.on('closed', () => {
    if (pendingProjectionWebContents === paneWebContents) {
      pendingProjectionWebContents = null;
    }
    if (projectionWindow === paneWindow) {
      projectionWindow = false;
    }
  });
}

ipcMain.on('viewer-render-start', (event, url) => {
  if (event.sender === projectionWindow?.webContents) {
    log.info(`[projection] Viewer entry loaded: ${url}`);
  }
});

ipcMain.on('viewer-boot-error', (event, message) => {
  if (event.sender === projectionWindow?.webContents) {
    log.error(`[projection] Viewer boot failed: ${message}`);
    trackApp('error', 'viewer-boot-error', String(message).slice(0, 200));
  }
});

ipcMain.on('viewer-runtime-error', (event, message) => {
  if (event.sender === projectionWindow?.webContents) {
    log.error(`[projection] Viewer runtime failed: ${message}`);
    trackApp('error', 'viewer-runtime-error', String(message).slice(0, 200));
  }
});

ipcMain.on('projection-render-state', (event, state) => {
  if (event.sender === projectionWindow?.webContents) {
    log.info(`[projection] React state: ${JSON.stringify(state)}`);
  }
});

/** Tell controller whether Swap Displays is available (2+ externals). */
function notifyDualDisplayState() {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  mainWindow.webContents.send('dual-display-state', {
    canSwap: getExternalDisplays().length >= 2,
  });
}

/**
 * Reconcile classic (Display 1) + optional teleprompter (Display 2) windows.
 * Prefer move-in-place over destroy/recreate so Display 1 does not blank.
 * Call on display topology changes — not on every show-line.
 * Swap uses swapDisplayRoles() instead (native FS move is broken on virtuals).
 */
function syncViewerWindows() {
  const { presenterDisplay, projectionDisplay } = resolveDisplayRoles();

  log.info(
    `[display] sync roles presenter=${presenterDisplay ? presenterDisplay.id : 'none'} ` +
      `projection=${projectionDisplay ? projectionDisplay.id : 'none'} ` +
      `viewerWin=${viewerWindow && !viewerWindow.isDestroyed() ? viewerWindow.displayId : 'none'} ` +
      `projWin=${projectionWindow && !projectionWindow.isDestroyed() ? projectionWindow.displayId : 'none'}`,
  );

  const movePresenter =
    presenterDisplay &&
    viewerWindow &&
    !viewerWindow.isDestroyed() &&
    viewerWindow.displayId !== presenterDisplay.id;
  const moveProjection =
    projectionDisplay &&
    projectionWindow &&
    !projectionWindow.isDestroyed() &&
    projectionWindow.displayId !== projectionDisplay.id;

  if (!presenterDisplay) {
    if (viewerWindow && !viewerWindow.isDestroyed()) {
      const previousPresenterWindow = viewerWindow;
      viewerWindow = false;
      previousPresenterWindow.close();
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send('remove-external-display');
      }
    }
  } else if (movePresenter) {
    placeWindowOnDisplay(viewerWindow, presenterDisplay);
  } else if (!viewerWindow || viewerWindow.isDestroyed()) {
    createViewer(
      lastPresenterIpc
        ? { send: lastPresenterIpc.channel, data: lastPresenterIpc.data }
        : undefined,
      presenterDisplay,
    );
  }

  if (!projectionDisplay) {
    if (projectionWindow && !projectionWindow.isDestroyed()) {
      const previousProjectionWindow = projectionWindow;
      projectionWindow = false;
      previousProjectionWindow.close();
    }
  } else if (moveProjection) {
    const projWin = projectionWindow;
    const projDisplay = projectionDisplay;
    const delayMs = movePresenter ? 100 : 0;
    setTimeout(() => {
      if (!projWin || projWin.isDestroyed()) return;
      placeWindowOnDisplay(projWin, projDisplay);
    }, delayMs);
  } else if (!projectionWindow || projectionWindow.isDestroyed()) {
    createProjection(projectionDisplay);
  }

  notifyDualDisplayState();
  trackDisplay2Connection();
}

/**
 * Swap = flip pins, create NEW windows (same path as initial load), then close old.
 * Do NOT: close-then-create (menu bar), or in-place loadURL (blank first swap).
 */
function swapDisplayRoles() {
  const externals = sortDisplaysStable(getExternalDisplays());
  if (externals.length < 2) {
    log.warn(
      `[display] swap ignored — need 2+ externals, got ${externals.length} ` +
        `(ids=${externals.map((d) => d.id).join(',')})`,
    );
    notifyDualDisplayState();
    return;
  }

  const previousPresenterId = pinnedPresenterDisplayId;
  const previousProjectionId = pinnedProjectionDisplayId;

  if (
    previousPresenterId != null &&
    previousProjectionId != null &&
    previousPresenterId !== previousProjectionId
  ) {
    pinnedPresenterDisplayId = previousProjectionId;
    pinnedProjectionDisplayId = previousPresenterId;
  } else {
    pinnedPresenterDisplayId = externals[1].id;
    pinnedProjectionDisplayId = externals[0].id;
  }

  log.info(
    `[display] swap pins ${previousPresenterId}/${previousProjectionId} → ` +
      `${pinnedPresenterDisplayId}/${pinnedProjectionDisplayId}; ` +
      `externals=${externals.map((d) => `${d.id}@(${d.bounds.x},${d.bounds.y})`).join(' ')}`,
  );

  const { presenterDisplay, projectionDisplay } = resolveDisplayRoles();
  const presenterIpc = lastPresenterIpc
    ? { send: lastPresenterIpc.channel, data: lastPresenterIpc.data }
    : undefined;

  const oldViewer = viewerWindow && !viewerWindow.isDestroyed() ? viewerWindow : null;
  const oldProjection =
    projectionWindow && !projectionWindow.isDestroyed() ? projectionWindow : null;

  // Detach globals so create* can run; keep old windows alive until new ones are up.
  viewerWindow = false;
  projectionWindow = false;
  if (oldViewer) {
    oldViewer.removeAllListeners('closed');
  }
  if (oldProjection) {
    oldProjection.removeAllListeners('closed');
  }

  if (presenterDisplay) {
    createViewer(presenterIpc, presenterDisplay);
  }
  if (projectionDisplay) {
    createProjection(projectionDisplay);
  }
  const createdViewer = viewerWindow;
  const createdProjection = projectionWindow;

  const closeOld = (win) => {
    if (!win || win.isDestroyed()) return;
    try {
      win.close();
    } catch (err) {
      /* ignore */
    }
  };

  // After old FS windows leave the displays, re-assert cover so macOS menu bar stays hidden.
  const recoverFullscreenAfterSwap = () => {
    setTimeout(() => {
      if (viewerWindow && !viewerWindow.isDestroyed() && presenterDisplay) {
        presentOnExternalDisplay(viewerWindow, presenterDisplay);
      }
      if (projectionWindow && !projectionWindow.isDestroyed() && projectionDisplay) {
        coverProjectionDisplay(projectionWindow, projectionDisplay);
      }
    }, 50);
  };

  // Close previous pair after new windows finish their first load (FS already applied).
  let pending = (presenterDisplay ? 1 : 0) + (projectionDisplay ? 1 : 0);
  let settled = false;
  let safetyTimer = null;
  const finishSwap = () => {
    if (settled) return;
    settled = true;
    clearTimeout(safetyTimer);
    closeOld(oldViewer);
    closeOld(oldProjection);
    recoverFullscreenAfterSwap();
  };
  const onNewReady = () => {
    pending -= 1;
    if (pending > 0) return;
    finishSwap();
  };

  if (viewerWindow && !viewerWindow.isDestroyed()) {
    viewerWindow.webContents.once('did-finish-load', onNewReady);
  }
  if (projectionWindow && !projectionWindow.isDestroyed()) {
    projectionWindow.webContents.once('did-finish-load', onNewReady);
  }
  if (pending === 0) {
    finishSwap();
  }

  // Safety: if load hangs, still tear down old windows and recover FS.
  // Skip once both windows have loaded, or if a newer swap already replaced them.
  safetyTimer = setTimeout(() => {
    if (
      (presenterDisplay && viewerWindow !== createdViewer) ||
      (projectionDisplay && projectionWindow !== createdProjection)
    ) {
      return;
    }
    finishSwap();
  }, 4000);

  notifyDualDisplayState();
}

ipcMain.on('projection-state-request', (event) => {
  const fromCurrentProjection =
    projectionWindow &&
    !projectionWindow.isDestroyed() &&
    event.sender === projectionWindow.webContents;
  const fromPendingProjection = event.sender === pendingProjectionWebContents;
  if (
    (!fromCurrentProjection && !fromPendingProjection) ||
    !mainWindow ||
    mainWindow.isDestroyed()
  ) {
    log.warn('[projection] Ignored state request from an unexpected renderer');
    return;
  }
  log.info('[projection] State request received from display renderer');
  mainWindow.webContents.send('projection-state-request');
});

ipcMain.on('projection-state-response', (event, state) => {
  if (event.sender !== mainWindow?.webContents) {
    log.warn('[projection] Ignored state response from an unexpected renderer');
    return;
  }
  const target = projectionWindow && !projectionWindow.isDestroyed() ? projectionWindow : null;
  const hasProjectionTarget =
    target || (pendingProjectionWebContents && !pendingProjectionWebContents.isDestroyed());
  const hasViewerTarget = viewerWindow && !viewerWindow.isDestroyed();
  if (!hasProjectionTarget && !hasViewerTarget) {
    log.warn('[projection] Ignored state response; no display window');
    return;
  }
  const payload = {
    ...state,
    viewport: projectionViewport,
    range: projectionRange,
  };
  log.info(`[projection] State response received; viewport=${Boolean(projectionViewport?.width)}`);
  // Display 2 (pane projection) needs the scaled viewport; Display 1 (ShabadDeck)
  // hydrates its store from the same snapshot so a swap isn't blank.
  if (target) {
    target.webContents.send('projection-state', payload);
  } else if (pendingProjectionWebContents && !pendingProjectionWebContents.isDestroyed()) {
    pendingProjectionWebContents.send('projection-state', payload);
  }
  if (hasViewerTarget) {
    viewerWindow.webContents.send('projection-state', payload);
  }
});

ipcMain.on('projection-viewport', (event, viewport) => {
  if (event.sender !== mainWindow?.webContents) return;
  projectionViewport = viewport;
  log.info(`[projection] Source pane viewport ${viewport.width}x${viewport.height}`);
  if (projectionWindow && !projectionWindow.isDestroyed()) {
    projectionWindow.webContents.send('projection-viewport', viewport);
  }
});

ipcMain.on('projection-range', (event, range) => {
  if (event.sender !== mainWindow?.webContents) return;
  projectionRange = range;
  if (projectionWindow && !projectionWindow.isDestroyed()) {
    projectionWindow.webContents.send('projection-range', range);
  }
});

function writeFileCallback(err) {
  if (err) {
    throw err;
  }
}

function createBroadcastFiles(arg) {
  const liveFeedLocation = store.get('userPrefs.app.live-feed-location');
  const userDataPath =
    liveFeedLocation === 'default' || !liveFeedLocation
      ? electron.app.getPath('desktop')
      : liveFeedLocation;
  const gurbaniFile = `${userDataPath}/sttm-Gurbani.txt`;
  const englishFile = `${userDataPath}/sttm-English.txt`;
  const transliterationFile = `${userDataPath}/sttm-Transliteration.txt`;

  try {
    if (arg.Line.Gurmukhi) {
      fs.writeFile(gurbaniFile, arg.Line.Gurmukhi.trim(), writeFileCallback);
      fs.appendFile(gurbaniFile, '\n', writeFileCallback);
      fs.writeFile(englishFile, arg.Line.English.trim(), writeFileCallback);
      fs.appendFile(englishFile, '\n', writeFileCallback);
      // In the language chosen in Settings; text is written exactly as the database gives it.
      // Read here, after the two files above are issued, so nothing about it can affect them.
      const transliterations = arg.Line.Transliteration || {};
      const transliteration =
        transliterations[savedSettingsCamelCase().transliterationLanguage] ||
        transliterations.English ||
        '';
      if (typeof transliteration === 'string') {
        fs.writeFile(transliterationFile, `${transliteration.trim()}\n`, writeFileCallback);
      }
    }
  } catch (err) {
    // eslint-disable-next-line no-console
    console.log(err);
  }
}

let seq = Math.floor(Math.random() * 100);

const showLine = async (line, socket = io) => {
  const lineWithSettings = line;
  lineWithSettings.languageSettings = {
    translation: savedSettings.translationLanguage,
    transliteration: savedSettings.transliterationLanguage,
  };

  const payload = lineWithSettings;
  if (Object.keys(line).length) {
    socket.emit('show-line', payload);
  }
  const zoomToken = store.get('userPrefs.app.zoomToken');
  if (zoomToken && line.Line && line.Line.Unicode) {
    try {
      await fetch(`${zoomToken}&seq=${seq}`, {
        method: 'POST',
        body: `${line.Line.Unicode}\n`,
      });
      seq += 1;
    } catch (e) {
      // TODO: zoom recommends retrying 4XX responses.
      log(e);
    }
  }
};

// The overlay page (e.g. an OBS browser source) reconnects on its own, also while the main
// window is closing or already gone (the app waits up to 30 s at quit for uploads). Asking a
// destroyed window threw "Object has been destroyed" in the main process mid-diwan, so answer
// from the last prefs the controller sent instead.
let lastOverlayPrefs = null;
const updateOverlayVars = (overlayPrefs) => {
  if (overlayPrefs) {
    lastOverlayPrefs = overlayPrefs;
    io.emit('update-prefs', overlayPrefs);
  } else if (mainWindow && !mainWindow.isDestroyed() && !mainWindow.webContents.isDestroyed()) {
    mainWindow.webContents.send('get-overlay-prefs');
  } else if (lastOverlayPrefs) {
    io.emit('update-prefs', lastOverlayPrefs);
  }
};

const emptyOverlay = () => {
  const emptyLine = {
    Line: {
      Gurmukhi: '',
      English: '',
      Punjabi: '',
      Transliteration: '',
    },
  };
  showLine(emptyLine);
  if (savedSettings.liveFeed) {
    createBroadcastFiles(emptyLine);
  }
};

const singleInstanceLock = app.requestSingleInstanceLock();

const listenForOverlay = (port) =>
  new Promise((resolve, reject) => {
    const onError = (error) => {
      http.removeListener('listening', onListening);
      reject(error);
    };
    const onListening = () => {
      http.removeListener('error', onError);
      global.overlayPort = http.address().port;
      resolve();
    };
    http.once('error', onError);
    http.once('listening', onListening);
    http.listen(port);
  });

const findOverlayPort = () =>
  new Promise((resolve, reject) => {
    portfinder.getPort(
      {
        // Re: http://www.sikhiwiki.org/index.php/Gurgadi
        ports: [1397, 1469, 1539, 1552, 1574, 1581, 1606, 1644, 1661, 1665, 1675, 1708],
        count: 1,
      },
      (error, port) => (error ? reject(error) : resolve(port)),
    );
  });

let startingOverlay = false;
const searchPorts = async () => {
  if (startingOverlay || http.listening) return;
  startingOverlay = true;
  try {
    const configured = Number(savedSettingsCamelCase().overlayServerPort);
    if (Number.isInteger(configured) && configured >= 1024 && configured <= 65535) {
      try {
        await listenForOverlay(configured);
        return;
      } catch (error) {
        log.warn('Could not bind configured overlay port', configured, error);
        await listenForOverlay(await findOverlayPort());
        dialog.showErrorBox(
          i18n.t('OVERLAY_ERR'),
          i18n.t('OVERLAY_PORT_FALLBACK', { configured, actual: global.overlayPort }),
        );
        return;
      }
    }
    await listenForOverlay(await findOverlayPort());
  } catch (error) {
    log.error('Could not start the overlay server', error);
    dialog.showErrorBox(i18n.t('OVERLAY_ERR'), i18n.t('NO_PORTS_AVAILABLE'));
  } finally {
    startingOverlay = false;
  }
};

ipcMain.on('toggle-obs-cast', (event, arg) => {
  if (arg) {
    searchPorts();
  } else {
    http.shutdown();
  }
});

if (overlayCast) {
  searchPorts();
}

const handleDeeplink = async (url) => {
  const urlObject = url.replace('sttm-desktop://', '').split('?');
  if (urlObject[0].includes('login')) {
    const loginData = new URLSearchParams(`?${urlObject[1]}`);
    const token = loginData.get('token');
    if (token) {
      try {
        saveToken(token);
        mainWindow.webContents.send('userToken', token);
      } catch {
        // eslint-disable-next-line no-console
        console.error('Error saving token');
      }
    }
  }
};

if (!singleInstanceLock) {
  app.quit();
} else {
  app.on('second-instance', (event, commandLine) => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      if (mainWindow.isMinimized()) {
        mainWindow.restore();
      }
      mainWindow.focus();
    }
    const deepLinkUrl = commandLine.find((arg) => arg.startsWith('sttm-desktop://'));
    if (deepLinkUrl) {
      handleDeeplink(deepLinkUrl);
    }
  });
}

app.on('open-url', (event, url) => {
  handleDeeplink(url);
});

app.on('ready', () => {
  if (!singleInstanceLock) return; // another STTM is running: this copy only hands over and quits
  // Retrieve the userid value, and if it's not there, assign it a new uuid.
  let userId = store.get('userId');

  // Reset the global state
  store.set('GlobalState', null);
  store.set('userPrefs.app.zoomToken', '');

  store.setUserPref('toolbar.language-settings', null);
  if (!userId) {
    userId = uuidv4();
    store.set('userId', userId);
  }
  const analytics = new Analytics();
  global.analytics = analytics;
  trackApp('app', 'app-start', process.platform, electron.screen.getAllDisplays().length);

  const screens = electron.screen;
  const { width, height } = screens.getPrimaryDisplay().workAreaSize;
  mainWindow = new BrowserWindow({
    minWidth: 800,
    minHeight: 600,
    width,
    height,
    frame: process.platform === 'linux', // show frame only on linux
    show: false,
    backgroundColor: '#000000',
    titleBarStyle: 'hidden',
    // Keep controller in Cmd+Tab / Dock (must not be a UIElement/accessory app).
    skipTaskbar: false,
    webPreferences: {
      nodeIntegration: true,
      enableRemoteModule: true,
      contextIsolation: false,
      webviewTag: true,
      nodeIntegrationInSubFrames: true,
      nodeIntegrationInWorker: true,
      media: true,
    },
  });
  // Dev + multi-display cover can leave the process as LSUIElement (no Cmd+Tab).
  // Force normal app activation so controller shows in app switcher / Dock.
  if (process.platform === 'darwin' && typeof app.setActivationPolicy === 'function') {
    try {
      app.setActivationPolicy('regular');
    } catch (err) {
      log.warn(`[app] setActivationPolicy failed: ${err.message}`);
    }
  }
  if (process.platform === 'darwin' && app.dock && typeof app.dock.show === 'function') {
    try {
      app.dock.show();
    } catch (err) {
      log.warn(`[app] dock.show failed: ${err.message}`);
    }
  }
  const splash = new BrowserWindow({
    width: 600,
    height: 400,
    transparent: true,
    frame: false,
    alwaysOnTop: true,
  });
  splash.loadURL(`file://${__dirname}/www/splash.html`);
  splash.center();
  remote.enable(mainWindow.webContents);

  // Set up session permission handler for microphone access (required for Windows)
  const { session } = electron;
  session.defaultSession.setPermissionRequestHandler((_webContents, permission, callback) => {
    if (permission === 'media') {
      // Allow microphone access
      callback(true);
    } else {
      // Deny other permissions by default
      callback(false);
    }
  });

  mainWindow.webContents.on('dom-ready', () => {
    const { presenterDisplay } = resolveDisplayRoles();
    if (presenterDisplay) {
      mainWindow.webContents.send(
        'external-display',
        JSON.stringify({
          width: presenterDisplay.size.width,
          height: presenterDisplay.size.height,
        }),
      );
    }
    splash.close();
    mainWindow.show();
    if (process.platform === 'darwin' && typeof app.setActivationPolicy === 'function') {
      try {
        app.setActivationPolicy('regular');
      } catch (err) {
        // ignore
      }
    }
    if (process.platform === 'darwin' && app.dock && typeof app.dock.show === 'function') {
      try {
        app.dock.show();
      } catch (err) {
        // ignore
      }
    }
    mainWindow.focus();
    const token = retrieveToken();
    if (token) {
      mainWindow.webContents.send('userToken', token);
    }
    // Platform-specific app stores have their own update mechanism
    // so only check if we're not in one. The tester build never auto-updates: its updater
    // points at the public sttm-desktop releases, and the next public release would replace
    // the tester app (and its bundled model) with the standard one.
    if (!appstore && !isUnsupportedWindow) {
      checkForUpdates();
    }
    // Show changelog if last version wasn't seen
    const lastSeen = store.get('changelog-seen');

    if (showChangelog()) {
      openSecondaryWindow('changelogWindow');
      if (lastSeen !== appVersion) {
        store.set('changelog-seen-count', 1);
      }
    }
    syncViewerWindows();
  });
  mainWindow.loadURL(`file://${__dirname}/www/index.html`);
  // A window that stays white means the page failed while loading. Write why to the log file
  // (electron-log, userData/logs/main.log) so a tester's report carries the cause.
  mainWindow.webContents.on('console-message', (_e, level, message, line, sourceId) => {
    // electron-log echoes main-process lines into the page console: skip those, or this loops.
    if (level >= 3 && !String(message).includes('[renderer]')) {
      log.error(`[renderer] ${message} (${sourceId}:${line})`);
    }
  });
  mainWindow.webContents.on('render-process-gone', (_e, details) => {
    log.error(`[renderer] gone: ${JSON.stringify(details)}`);
    lifeLog(`main window renderer gone: ${JSON.stringify(details)}`);
  });
  // Why a window went away mid-diwan (Leicester, Dec 2026: the main window closed and nothing
  // said why): a freeze, a crash, Windows logging off/shutting down, or someone closing it.
  let frozenAt = 0;
  mainWindow.on('unresponsive', () => {
    if (frozenAt) return;
    frozenAt = Date.now();
    lifeLog('main window not responding');
  });
  mainWindow.on('responsive', () => {
    if (!frozenAt) return;
    lifeLog(`main window responding again after ${((Date.now() - frozenAt) / 1000).toFixed(1)} s`);
    frozenAt = 0;
  });
  // Heartbeat: Windows' "not responding" only fires when input waits on the page, so also ask
  // the page every 10 s; no answer in 15 s is a freeze (logged once, and its end).
  const heartbeat = setInterval(() => {
    if (!mainWindow || mainWindow.isDestroyed() || mainWindow.webContents.isDestroyed()) {
      clearInterval(heartbeat);
      return;
    }
    const asked = Date.now();
    let answered = false;
    const late = setTimeout(() => {
      if (!answered && !frozenAt) {
        frozenAt = asked;
        lifeLog('main window not responding (no heartbeat for 15 s)');
      }
    }, 15000);
    mainWindow.webContents
      .executeJavaScript('1', true)
      .then(() => {
        answered = true;
        clearTimeout(late);
        if (frozenAt) {
          lifeLog(
            `main window responding again after ${((Date.now() - frozenAt) / 1000).toFixed(1)} s`,
          );
          frozenAt = 0;
        }
      })
      .catch(() => {});
  }, 10000);
  mainWindow.on('session-end', () => lifeLog('Windows is logging off or shutting down'));
  mainWindow.on('close', () => {
    let how = 'window closed (title bar, Alt+F4 or the taskbar)';
    if (quitRequested) how = 'app quit (menu, Ctrl+Q or an update)';
    if (frozenAt) {
      how += `, while not responding for ${((Date.now() - frozenAt) / 1000).toFixed(1)} s`;
    }
    lifeLog(`main window closing: ${how}`);
  });
  mainWindow.webContents.on('did-fail-load', (_e, code, description, url) => {
    log.error(`[renderer] failed to load ${url}: ${code} ${description}`);
  });

  // Automated smoke test: `VF_SMOKE=1 electron .` (or `npm run smoke`).
  // Launches the real app, waits for the renderer to settle, then checks
  // whether the ErrorBoundary fallback tripped or the renderer logged errors,
  // prints a machine-readable PASS/FAIL to stdout, and quits. Lets a crash be
  // detected without a human watching the window.
  if (process.env.VF_SMOKE) {
    const rendererErrors = [];
    mainWindow.webContents.on('console-message', (_e, level, message) => {
      // level 3 === error
      if (level >= 3) rendererErrors.push(message);
    });
    mainWindow.webContents.on('render-process-gone', (_e, details) => {
      // eslint-disable-next-line no-console
      console.log(`SMOKE_RESULT: FAIL renderer-gone ${JSON.stringify(details)}`);
      app.exit(1);
    });
    mainWindow.webContents.on('did-finish-load', () => {
      const waitMs = parseInt(process.env.VF_SMOKE_WAIT || '6000', 10);
      setTimeout(() => {
        mainWindow.webContents
          .executeJavaScript(
            `(function () {
              const h = document.querySelector('h2');
              const boundaryTripped = !!(h && /Render error/.test(h.textContent || ''));
              const pre = document.querySelector('pre');
              return { boundaryTripped, stack: pre ? pre.textContent : null };
            })()`,
          )
          .then((r) => {
            const ok = !r.boundaryTripped && rendererErrors.length === 0;
            // eslint-disable-next-line no-console
            console.log(`SMOKE_RESULT: ${ok ? 'PASS' : 'FAIL'}`);
            if (r.boundaryTripped) {
              // eslint-disable-next-line no-console
              console.log(`SMOKE_BOUNDARY_STACK:\n${r.stack}`);
            }
            if (rendererErrors.length) {
              // eslint-disable-next-line no-console
              console.log(`SMOKE_CONSOLE_ERRORS:\n${rendererErrors.join('\n---\n')}`);
            }
            app.exit(ok ? 0 : 1);
          })
          .catch((err) => {
            // eslint-disable-next-line no-console
            console.log(`SMOKE_RESULT: FAIL eval-error ${err && err.message}`);
            app.exit(1);
          });
      }, waitMs);
    });
  }

  if (!store.get('user-agent')) {
    store.set('user-agent', mainWindow.webContents.getUserAgent());
  }

  // Close all other windows if closing the main
  mainWindow.on('close', () => {
    if (display2Connected) {
      trackDisplay('display-2-disconnected');
      display2Connected = false;
    }
    emptyOverlay();
    if (viewerWindow && !viewerWindow.isDestroyed()) viewerWindow.close();
    if (projectionWindow && !projectionWindow.isDestroyed()) projectionWindow.close();
    viewerWindow = false;
    projectionWindow = false;
    embeddedViewerWebContents = null;
    global.webview = null;
    const changelogWindow = secondaryWindows.changelogWindow.obj;
    if (changelogWindow && !changelogWindow.isDestroyed()) {
      changelogWindow.close();
    }
  });

  screens.on('display-added', () => syncViewerWindows());
  screens.on('display-removed', () => syncViewerWindows());
  screens.on('display-metrics-changed', () => syncViewerWindows());

  globalShortcut.register('CommandOrControl+Shift+I', () => {
    if (mainWindow) {
      mainWindow.webContents.openDevTools();
    }
  });
});

// Quit when all windows are closed.
app.on('window-all-closed', () => {
  // On OS X it is common for applications and their menu bar
  // to stay active until the user quits explicitly with Cmd + Q
  // if (process.platform !== 'darwin') {
  app.quit();
  // }
});

ipcMain.handle('send-to-bani-controller', async (event, data) => {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('bani-controller-data', data);
  }
  return { success: true };
});

ipcMain.on('enable-wc-webview', (event, data) => {
  const webViewWC = webContents.fromId(parseInt(data, 10));
  if (!webViewWC || webViewWC.isDestroyed()) {
    log.warn('[preview] enable-wc-webview: invalid webContents id');
    return;
  }
  // Track controller embedded preview separately from external Display 1/2 windows.
  embeddedViewerWebContents = webViewWC;
  remote.enable(webViewWC);
  webViewWC.send('wc-webview-enabled');
  sendToViewerWindows('wc-webview-enabled');
});

ipcMain.on('cast-session-active', () => {
  mainWindow.webContents.send('cast-session-active');
});

ipcMain.on('cast-session-stopped', () => {
  mainWindow.webContents.send('cast-session-stopped');
});

ipcMain.on('cast-to-receiver', (event) => {
  event.reply('cast-verse', 'update verse');
});

ipcMain.on('checkForUpdates', checkForUpdates);
// "Update now" in the Voice Autopilot gear. Builds that never update (development, app stores,
// an unsupported Windows) answer "unavailable".
const canUpdateNow = () =>
  process.env.NODE_ENV !== 'development' && !appstore && !isUnsupportedWindow;
ipcMain.handle('update-now:info', () => ({ version: appVersion, available: canUpdateNow() }));
ipcMain.on('update-now:start', () => {
  if (!canUpdateNow()) {
    sendUpdateNow('unavailable');
    return;
  }
  if (updateDownloaded) {
    sendUpdateNow('installing');
    autoUpdater.quitAndInstall();
    return;
  }
  updateNow = true;
  sendUpdateNow('checking');
  Promise.resolve()
    .then(() => autoUpdater.checkForUpdates())
    .then((result) => {
      // An app that is not packaged gets no answer and no event from the updater.
      if (!result && updateNow) {
        updateNow = false;
        sendUpdateNow('unavailable');
      }
    })
    .catch(() => {
      if (updateNow) {
        updateNow = false;
        sendUpdateNow('error');
      }
    });
});
ipcMain.on('quitAndInstall', () => autoUpdater.quitAndInstall());

ipcMain.on('clear-apv', () => {
  sendToViewerWindows('clear-apv');
});

ipcMain.on('save-overlay-settings', (event, overlayPrefs) => {
  updateOverlayVars(JSON.parse(overlayPrefs));
});

ipcMain.on('toggle-recording', (_event, payload) => {
  toggleRecording(payload || {});
});

// The renderer's microphone really started: time the verse events from here, so the
// verse timestamps line up with the WAV.
ipcMain.on('recording-audio-started', (_event, { at } = {}) => {
  if (isRecording && Number.isFinite(at)) recordingStartTime = at;
});

ipcMain.on('recording-upload-result', (_event, { ok, seconds } = {}) => {
  trackRecording(ok ? 'upload-succeeded' : 'upload-failed', {
    value: Number.isFinite(seconds) ? seconds.toFixed(1) : '',
  });
});

ipcMain.handle('get-recording-settings', () => recordingPrefs());

ipcMain.handle('save-recording-settings', (_event, { gurdwaraName } = {}) => {
  const wasReady = recordingReady();
  if (typeof gurdwaraName === 'string') store.set('recording.gurdwaraName', gurdwaraName);
  if (!wasReady && recordingReady()) {
    trackRecording('recording-settings-saved');
  }
  return recordingPrefs();
});

// The sevadaar agreed to the recording consent (shown before the first recording, and again
// whenever its wording changes: RECORDING_CONSENT_VERSION).
ipcMain.handle('give-recording-consent', () => {
  store.set('recording.consent', {
    version: RECORDING_CONSENT_VERSION,
    at: new Date().toISOString(),
    gurdwara: store.get('recording.gurdwaraName') || '',
  });
  trackRecording('consent-given');
  return recordingPrefs();
});

ipcMain.on('recording-event', (_event, payload) => {
  if (!isRecording || !payload || payload.event !== 'verse' || payload.verseId == null) {
    return;
  }

  recordingEvents.push({
    verseId: payload.verseId,
    t: Math.max(0, (Date.now() - recordingStartTime) / 1000),
  });
});

ipcMain.on('deleteToken', () => {
  deleteToken();
});

// The Blank slide hides the Bani Overlay. When a pangti follows it, the pangti goes up first and
// then the overlay comes back, so the one from before the Blank slide is not seen in between. Going
// back to the same pangti sends no new line: after a moment the last one is sent again.
const OVERLAY_BACK_MS = 300;
let overlayBlank = false;
let overlayBackTimer = null;

const setOverlayBlank = (blank) => {
  clearTimeout(overlayBackTimer);
  overlayBackTimer = null;
  overlayBlank = blank;
  io.emit('overlay-blank', blank);
};

ipcMain.on('overlay-blank', (event, { blank, slideUp }) => {
  if (blank || slideUp) {
    setOverlayBlank(blank);
  } else if (overlayBlank) {
    clearTimeout(overlayBackTimer);
    overlayBackTimer = setTimeout(() => {
      if (lastLine) io.emit('show-line', lastLine);
      setOverlayBlank(false);
    }, OVERLAY_BACK_MS);
  }
});

// The teleprompter page (www/obs/teleprompter.html): the pangtis of the Shabad or Bani that is
// open, which of them is current, and how the page should look. Nothing else is sent to it, and
// the slides and announcements it gets no message for never reach it.
const teleprompter = { prefs: null, pangtis: null, current: null };
['prefs', 'pangtis', 'current'].forEach((name) => {
  ipcMain.on(`teleprompter-${name}`, (event, data) => {
    teleprompter[name] = data;
    io.emit(`teleprompter-${name}`, data);
  });
});

io.on('connection', (socket) => {
  Object.keys(teleprompter).forEach((name) => {
    if (teleprompter[name]) socket.emit(`teleprompter-${name}`, teleprompter[name]);
  });
  socket.emit('overlay-blank', overlayBlank);
  // Only to the page that just opened: the pages already open have them.
  if (lastOverlayPrefs) socket.emit('update-prefs', lastOverlayPrefs);
  else updateOverlayVars();
  if (lastLine) {
    showLine(lastLine, socket);
  }
});

ipcMain.on('show-line', (event, arg) => {
  const linePayload = JSON.parse(arg);
  // paneSync messages are for Display 2 (pane projection) only — they carry no
  // Line. They must not become the "last presenter line" (replayed to Display 1
  // on swap/recreate) or feed/create the overlay, or the line display comes up
  // blank after a swap until the next real line is picked.
  const isPaneSync = linePayload && linePayload.paneSync === true;
  if (!isPaneSync) {
    lastLine = linePayload;
    lastPresenterIpc = { channel: 'show-line', data: linePayload };
    showLine(linePayload);
    if (overlayBackTimer) setOverlayBlank(false);
  }
  if (viewerWindow && !viewerWindow.isDestroyed()) {
    if (!isPaneSync) {
      viewerWindow.webContents.send('show-line', linePayload);
    }
  } else if (!isPaneSync) {
    createViewer({ send: 'show-line', data: linePayload });
  }
  if (projectionWindow && !projectionWindow.isDestroyed()) {
    projectionWindow.webContents.send('show-line', linePayload);
  }
  // In-app preview (single monitor): must receive show-line even when no external
  // Display 1. It mirrors the overlay, so it skips Display-2-only paneSync.
  if (!isPaneSync && embeddedViewerWebContents && !embeddedViewerWebContents.isDestroyed()) {
    try {
      embeddedViewerWebContents.send('show-line', linePayload);
    } catch (err) {
      log.warn(`[preview] show-line to embedded webview failed: ${err.message}`);
    }
  }
  // Do not call syncViewerWindows() here — display order thrash was blanking Display 1.
  if (linePayload.live) {
    createBroadcastFiles(linePayload);
  }
});

ipcMain.on('show-misc-text', (event, arg) => {
  io.emit('show-misc-text', arg);
});

ipcMain.on('show-empty-slide', () => {
  emptyOverlay();
});

ipcMain.on('show-text', (event, arg) => {
  const { isGurmukhi, text, unicode } = JSON.parse(arg);
  const textLine = {
    Line: {
      Gurmukhi: isGurmukhi ? text : '',
      English: !isGurmukhi ? text : '',
      Unicode: unicode,
      Punjabi: '',
      Transliteration: {
        devanagari: '',
        English: '',
      },
      Translation: {
        Spanish: '',
        English: '',
        Hindi: '',
      },
    },
  };

  const emptyLine = {
    Line: {
      Gurmukhi: '',
      English: '',
      Punjabi: '',
      Transliteration: {
        devanagari: '',
        English: '',
      },
      Translation: {
        Spanish: '',
        English: '',
        Hindi: '',
      },
    },
  };

  const announcementOverlay = store.getUserPref('app.announcement-overlay');
  if (arg.isAnnouncement && !announcementOverlay) {
    showLine(emptyLine);
  } else {
    showLine(textLine);
  }

  if (viewerWindow && !viewerWindow.isDestroyed()) {
    viewerWindow.webContents.send('show-text', arg);
  } else {
    createViewer({ send: 'show-text', data: arg });
  }
  lastPresenterIpc = { channel: 'show-text', data: arg };
  if (arg.live) {
    createBroadcastFiles(arg);
  }
});

ipcMain.on('toggle-viewer-window', (event, arg) => {
  if (viewerWindow && !viewerWindow.isDestroyed()) {
    if (arg) {
      const d =
        electron.screen.getAllDisplays().find((disp) => disp.id === viewerWindow.displayId) ||
        resolveDisplayRoles().presenterDisplay;
      if (d) presentOnExternalDisplay(viewerWindow, d);
      else viewerWindow.show();
    } else {
      viewerWindow.hide();
    }
  }
  if (projectionWindow && !projectionWindow.isDestroyed()) {
    if (arg) {
      const d =
        electron.screen.getAllDisplays().find((disp) => disp.id === projectionWindow.displayId) ||
        resolveDisplayRoles().projectionDisplay;
      if (d) coverProjectionDisplay(projectionWindow, d);
      else projectionWindow.show();
    } else {
      projectionWindow.hide();
    }
  }
});

ipcMain.on('swap-display-roles', () => {
  trackDisplay('swap-display-used');
  swapDisplayRoles();
});

ipcMain.on('dual-display-state-request', () => {
  notifyDualDisplayState();
});

ipcMain.on('presenter-view', (event, arg) => {
  if (viewerWindow && !viewerWindow.isDestroyed()) {
    if (!arg) {
      viewerWindow.hide();
    } else {
      const d =
        electron.screen.getAllDisplays().find((disp) => disp.id === viewerWindow.displayId) ||
        resolveDisplayRoles().presenterDisplay;
      if (d) presentOnExternalDisplay(viewerWindow, d);
      else viewerWindow.show();
    }
  }
  if (projectionWindow && !projectionWindow.isDestroyed()) {
    if (!arg) {
      projectionWindow.hide();
    } else {
      const d =
        electron.screen.getAllDisplays().find((disp) => disp.id === projectionWindow.displayId) ||
        resolveDisplayRoles().projectionDisplay;
      if (d) coverProjectionDisplay(projectionWindow, d);
      else projectionWindow.show();
    }
  }
});

ipcMain.on('scroll-from-main', (event, arg) => {
  sendToViewerWindows('send-scroll', arg);
});

ipcMain.on('next-ang', (event, arg) => {
  sendToViewerWindows('show-ang', arg);
  mainWindow.webContents.send('next-ang', arg);
});

ipcMain.on('scroll-pos', (event, arg) => {
  mainWindow.webContents.send('send-scroll', arg);
});

ipcMain.on('update-settings', () => {
  sendToViewerWindows('update-settings');
  mainWindow.webContents.send('sync-settings');
});

// A Gurbani database with a new schema version was downloaded. It is put in place on
// the next launch (see installPendingDB in desktop_scripts.js), so offer a restart.
ipcMain.on('database-update-pending', () => {
  dialog
    .showMessageBox(mainWindow, {
      type: 'info',
      buttons: [i18n.t('DATABASE_UPDATE.LATER'), i18n.t('DATABASE_UPDATE.RESTART_NOW')],
      defaultId: 1,
      cancelId: 0,
      title: i18n.t('DATABASE_UPDATE.TITLE'),
      message: i18n.t('DATABASE_UPDATE.TITLE'),
      detail: i18n.t('DATABASE_UPDATE.DETAIL'),
    })
    .then(({ response }) => {
      trackApp('database', 'db-update-restart', response === 1 ? 'restart-now' : 'later');
      if (response === 1) {
        app.relaunch();
        app.exit(0);
      }
    });
});

// A new AI translations database was downloaded; every window reopens it
ipcMain.on('ai-translations-updated', () => {
  BrowserWindow.getAllWindows().forEach((win) => {
    win.webContents.send('ai-translations-updated');
  });
});

ipcMain.on('save-settings', (event, setting) => {
  sendToViewerWindows('save-settings', setting);
});

ipcMain.on('update-viewer-setting', (event, setting) => {
  sendToViewerWindows('update-viewer-setting', setting);
  // "Collect statistics" in Settings turns analytics on or off straight away.
  try {
    const { stateName, payload } = JSON.parse(setting);
    if (stateName === 'statistics' && global.analytics) {
      global.analytics.setEnabled(payload);
    }
  } catch (e) {
    // Not a setting update we need
  }
});

ipcMain.on('update-global-setting', (event, setting) => {
  mainWindow.webContents.send('update-global-setting', setting);
});

ipcMain.on('set-user-setting', (event, settingChanger) => {
  mainWindow.webContents.send('set-user-setting', settingChanger);
});

// Voice-Follow's start screen: the system microphone permission, read without asking.
// 'denied'/'restricted' show the "Microphone access needed" screen; 'unknown' where the
// system has no such setting (Linux).
ipcMain.handle('voice-follow:mic-access', () => {
  try {
    if ((platform === 'darwin' || platform === 'win32') && systemPreferences.getMediaAccessStatus) {
      return systemPreferences.getMediaAccessStatus('microphone');
    }
  } catch (error) {
    // Fall through: the screen then relies on the capture error instead.
  }
  return 'unknown';
});

// The Voice Autopilot setting "Open and start by itself" was switched.
ipcMain.handle('open-at-login', (_event, on) => {
  try {
    const ok = setOpenAtLogin(app, platform, !!on);
    if (!ok) log.warn(`[open-at-login] the system did not turn it ${on ? 'on' : 'off'}`);
    return ok;
  } catch (error) {
    log.error('[open-at-login]', error);
    return false;
  }
});

ipcMain.on('get-media-access-status', async (event, mediaType) => {
  try {
    // macOS-specific API
    if (platform === 'darwin' && systemPreferences.askForMediaAccess) {
      const isGranted = await systemPreferences.askForMediaAccess(mediaType);
      if (!isGranted) {
        if (mediaType === 'microphone') {
          shell.openExternal(
            'x-apple.systempreferences:com.apple.preference.security?Privacy_Microphone',
          );
        }
      }
      event.reply('media-access-status', isGranted ? 'granted' : 'denied');
    } else {
      event.reply('media-access-status', 'granted');
    }
  } catch (error) {
    console.error('Error checking media access status:', error);
    event.reply('media-access-status', 'granted');
  }
});

module.exports = {
  openSecondaryWindow,
  appVersion,
  checkForUpdates,
  autoUpdater,
  store,
  themes,
  appstore,
  i18n,
  isUnsupportedWindow,
};
