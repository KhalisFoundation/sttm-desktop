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
const currentTheme = themes.find((theme) => theme.key === store.getUserPref('app.theme'));
if (currentTheme === undefined) {
  store.setUserPref('app.theme', themes[0].key);
}

let mainWindow;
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
const RECORDING_KINDS = [
  'kirtan',
  'raag_darbar',
  'paath',
  'sangat_paath',
  'akhand_kirtan', // AKJ: sangat sings together, many instruments
  'dodra_kirtan', // Dodra: fewer instruments, more sangat singing
  'katha',
  'other',
];
const RECORDING_VISIBILITY = ['public', 'private'];
// Bani sung as Kirtan used to be its own choice ("Sung Paath"). It is Kirtan now, so an Auto-record
// setup saved with the old choice moves to Kirtan the first time it is read.
const savedAlways = () => {
  const always = store.get('recording.always') || null;
  if (always && always.kind === 'sung_bani') {
    always.kind = 'kirtan';
    store.set('recording.always', always);
  }
  return always;
};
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
// Every recording is saved in parts, so each part uploads while the diwan goes on: a laptop that
// sleeps, loses power or is never stopped has lost at most the part being recorded. Every part is
// a recording folder of its own; series + part tie them together.
// Auto-record (set up once from the Record card): recording also starts by itself whenever STTM
// opens, and nobody has to press Stop.
const RECORDING_PART_MS = Number(process.env.STTM_DATA_PART_MS) || 10 * 60 * 1000;
let recordingAlways = false;
let recordingSeries = null; // id of the first part
let recordingPart = 1;
let recordingPartTimer = null;
// Auto-record does not record all day. It waits ("armed", microphone open, nothing saved) until
// the first pangti goes up, records while pangtis keep changing, and ends the recording once
// none has changed for RECORDING_IDLE_MS: the diwan is over. The next pangti starts a new one.
const RECORDING_IDLE_MS = Number(process.env.STTM_DATA_IDLE_MS) || 10 * 60 * 1000;
let autoArmed = null; // { kind, visibility, mic, micLabel } while Auto-record is waiting or recording
let lastVerseAt = 0; // when the last pangti went up
let recordingIdleTimer = null;
let recordingEnd = null; // how the recording ended; only on its last part
// While a recording is being made the computer is kept from going to sleep by itself (the screen
// may still switch off). A laptop left on a table through a long diwan used to fall asleep and
// the rest was never recorded. Closing the lid or pressing the power button still sleeps it.
let keepAwakeId = null;
function keepAwake(on) {
  const { powerSaveBlocker } = electron;
  try {
    if (on && keepAwakeId === null) {
      keepAwakeId = powerSaveBlocker.start('prevent-app-suspension');
    } else if (!on && keepAwakeId !== null) {
      powerSaveBlocker.stop(keepAwakeId);
      keepAwakeId = null;
    }
  } catch (_) {
    keepAwakeId = null; // not available here: recording still works
  }
}

const uploadKeyOk = () => Boolean(injectedUploadSas && !injectedUploadSas.startsWith('__'));

function recordingPrefs() {
  const consent = store.get('recording.consent') || null;
  return {
    gurdwaraName: store.get('recording.gurdwaraName') || '',
    uploadsAvailable: uploadKeyOk(),
    consentGiven: Boolean(consent && consent.version === RECORDING_CONSENT_VERSION),
    consentVersion: RECORDING_CONSENT_VERSION,
    recordingsDir,
    partMinutes: Math.round((RECORDING_PART_MS / 60000) * 10) / 10, // a part uploads this often
    // { kind, visibility, mic, micLabel } when "Always record" is on, else null
    always: savedAlways(),
    armed: Boolean(autoArmed), // Auto-record is waiting for, or recording, a diwan right now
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
  // The Gurdwara Sahib's name is required: every recording is filed under it.
  return prefs.consentGiven && Boolean(prefs.gurdwaraName.trim());
}

// Written at Stop, next to the WAV the renderer saves into <dir>/audio/: the verses the sevadaar
// showed (human.jsonl, the shadow format the uploader reads) and the session's metadata.
function writeRecordingFiles() {
  fs.mkdirSync(recordingSessionDir, { recursive: true });
  const human = recordingEvents
    // carried: the pangti was already on screen when this part began
    .map((e) => JSON.stringify({ t: e.t, verseId: e.verseId, ...(e.carried && { carried: true }) }))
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
        ...(recordingAlways && { always: true }),
        // The recording this part belongs to (the id of its first part) and which part it is.
        series: recordingSeries,
        part: recordingPart,
        ...(recordingAlways && {
          // seconds from the last pangti going up to the end of this part's audio
          sinceLastPangtiS: Math.round((Date.now() - lastVerseAt) / 100) / 10,
        }),
        // On the last part of a recording: why it ended ('stop' = Stop was pressed, 'app-closed',
        // 'switch' = the kind, Private/Public or the input was changed while recording, and a new
        // recording took over; "to" is its kind, when the audio carries on without a gap).
        // Auto-record adds 'idle' = no pangti went up for idleS seconds, so the diwan ended around
        // the last pangti; the audio after it is the tail (the last pangti being sung, then
        // whatever followed). A recording with no part that has "end" was cut short (power, crash)
        // or stopped within a second of a part closing (so short a part is not kept).
        ...(recordingEnd && { end: recordingEnd }),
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

// Close the part being recorded and carry straight on into the next one. The audio is not
// interrupted (the renderer switches files between two samples).
function rollRecording() {
  if (!isRecording) return;
  const prev = { sessionId: recordingSessionId, folderPath: recordingSessionDir };
  const last = recordingEvents[recordingEvents.length - 1];
  writeRecordingFiles();
  recordingPart += 1;
  recordingStartTime = Date.now();
  recordingSessionId = new Date(recordingStartTime).toISOString().replace(/[:.]/g, '-');
  recordingSessionDir = path.join(recordingsDir, recordingSessionId);
  fs.mkdirSync(recordingSessionDir, { recursive: true });
  // What is on screen now is still on screen when the next part begins.
  recordingEnd = null;
  recordingEvents = last ? [{ verseId: last.verseId, t: 0, carried: true }] : [];
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('recording-roll', {
      prev,
      next: { sessionId: recordingSessionId, folderPath: recordingSessionDir },
    });
  }
}

// Another kind was picked on the record bar while recording, or Private/Public was changed in the
// Record card: this recording ends here (its last part says so) and a new one starts at once with
// the new answers. It rides on rollRecording, so the audio is not interrupted: the renderer
// switches files between two samples, and the finished part uploads as usual. An Auto-record
// recording stays one (it still ends by itself).
function switchRecording({ kind = recordingKind, visibility = recordingVisibility } = {}) {
  if (!isRecording) return;
  if (!RECORDING_KINDS.includes(kind) || !RECORDING_VISIBILITY.includes(visibility)) return;
  if (kind === recordingKind && visibility === recordingVisibility) return;
  recordingEnd = { reason: 'switch', to: kind };
  rollRecording(); // writes the last part (with end) and opens the next folder
  recordingKind = kind;
  recordingVisibility = visibility;
  recordingSeries = recordingSessionId; // a new recording: its own series, from part 1
  recordingPart = 1;
  clearInterval(recordingPartTimer);
  recordingPartTimer = setInterval(rollRecording, RECORDING_PART_MS);
  trackRecording('recording-switched', { value: `${recordingKind}/${recordingVisibility}` });
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('recording-switched', {
      kind: recordingKind,
      visibility: recordingVisibility,
      startedAt: recordingStartTime,
    });
  }
}

function sendArmed() {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('recording-arm', { armed: Boolean(autoArmed) });
  }
}

// auto: started or ended by Auto-record itself (first pangti / no pangti for a while), not by the
// Record button. reason: why it ended.
function toggleRecording(payload = {}, { auto = false, reason = 'stop' } = {}) {
  if (!recordingReady()) return;
  // Auto-record set up (the card in Settings) or STTM just opened with it on: remember the
  // answers and wait for the first pangti. Nothing is recorded yet. Set up again while a recording
  // runs: kept for the next one, and the recording carries on.
  if (!auto && payload.always === true) {
    autoArmed = {
      kind: RECORDING_KINDS.includes(payload.kind) ? payload.kind : 'kirtan',
      visibility: RECORDING_VISIBILITY.includes(payload.visibility)
        ? payload.visibility
        : 'private',
      mic: MIC_SOURCES.includes(payload.mic) ? payload.mic : null,
      micLabel: typeof payload.micLabel === 'string' ? payload.micLabel.slice(0, 120) : '',
    };
    store.set('recording.always', autoArmed);
    sendArmed();
    return;
  }

  // Record pressed just as Auto-record's first pangti started a recording: not a Stop.
  if (isRecording && payload.start === true) return;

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
    recordingAlways = auto;
    recordingSeries = recordingSessionId;
    recordingPart = 1;
    recordingEnd = null;
    lastVerseAt = Date.now();
    clearInterval(recordingPartTimer);
    clearInterval(recordingIdleTimer);
    recordingPartTimer = setInterval(rollRecording, RECORDING_PART_MS);
    keepAwake(true);
    if (recordingAlways) {
      recordingIdleTimer = setInterval(
        () => {
          if (isRecording && Date.now() - lastVerseAt >= RECORDING_IDLE_MS) {
            toggleRecording({}, { auto: true, reason: 'idle' });
          }
        },
        Math.min(30000, RECORDING_IDLE_MS / 4),
      );
    }
    trackRecording('recording-started', {
      value: `${recordingKind}/${recordingVisibility}${recordingAlways ? '/always' : ''}`,
    });
  } else {
    isRecording = false;
    clearInterval(recordingPartTimer);
    clearInterval(recordingIdleTimer);
    keepAwake(false);
    recordingEnd = { reason };
    if (recordingAlways) {
      recordingEnd.idleS = RECORDING_IDLE_MS / 1000;
      // Stop pressed during an Auto-record recording: it stays off until STTM is opened again.
      if (!auto) autoArmed = null;
    }
    writeRecordingFiles();
    recordingEnd = null;
    trackRecording('recording-stopped', { value: recordingAlways ? reason : '' });
  }

  const state = {
    isRecording,
    sessionId: recordingSessionId,
    folderPath: recordingSessionDir,
    kind: recordingKind,
    visibility: recordingVisibility,
    startedAt: recordingStartTime,
    always: recordingAlways,
    armed: Boolean(autoArmed),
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
let lastLine;

function openSecondaryWindow(windowName) {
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
  const validHost =
    host && (host.toLowerCase() === 'localhost' || isIP(host.replace(/^\[|\]$/g, '')));
  if (!validHost || req.get('origin')) {
    return res
      .status(403)
      .json({ error: 'Use an HTTP client with the STTM IP address or localhost' });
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
  }
});
autoUpdater.on('update-not-available', () => {
  if (!isUnsupportedWindow) {
    mainWindow.webContents.send('update-not-available');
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
  if (!isUnsupportedWindow) {
    mainWindow.webContents.send('update-downloaded');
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
        if (response === 1 || response === '1') {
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
  }
});

ipcMain.on('viewer-runtime-error', (event, message) => {
  if (event.sender === projectionWindow?.webContents) {
    log.error(`[projection] Viewer runtime failed: ${message}`);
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

const updateOverlayVars = (overlayPrefs) => {
  if (overlayPrefs) {
    io.emit('update-prefs', overlayPrefs);
  } else {
    mainWindow.webContents.send('get-overlay-prefs');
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
    // Closed while still recording: keep what was recorded. The files Stop would have written are
    // written now, so the recording uploads at the next launch.
    if (isRecording) {
      isRecording = false;
      clearInterval(recordingPartTimer);
      clearInterval(recordingIdleTimer);
      keepAwake(false);
      recordingEnd = { reason: 'app-closed' };
      if (recordingAlways) recordingEnd.idleS = RECORDING_IDLE_MS / 1000;
      try {
        writeRecordingFiles();
      } catch (_) {
        /* the audio stays on disk either way */
      }
    }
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

ipcMain.on('switch-recording', (_event, payload) => {
  switchRecording(payload || {});
});

// The input was changed in the Record card while recording: another microphone has to be opened,
// so this recording stops and a new one starts. Auto-record stays on, now with the new input.
// The input was chosen in the Record card: Auto-record (waiting or recording) uses it from now on,
// and writes it with its recordings.
function setArmedInput({ mic, micLabel } = {}) {
  if (!autoArmed) return;
  autoArmed = {
    ...autoArmed,
    mic: MIC_SOURCES.includes(mic) ? mic : null,
    micLabel: typeof micLabel === 'string' ? micLabel.slice(0, 120) : '',
  };
  store.set('recording.always', autoArmed);
}

ipcMain.on('set-recording-input', (_event, payload) => setArmedInput(payload || {}));

ipcMain.on('restart-recording', (_event, payload) => {
  if (!isRecording || !payload) return;
  const auto = recordingAlways;
  setArmedInput(payload);
  const last = recordingEvents[recordingEvents.length - 1];
  toggleRecording({}, { auto, reason: 'switch' });
  toggleRecording(payload, { auto });
  // What is on screen is still on screen in the new recording (as when the kind is switched).
  if (isRecording && last) recordingEvents = [{ verseId: last.verseId, t: 0, carried: true }];
});

// The renderer's microphone really started: time the verse events from here, so the
// verse timestamps line up with the WAV.
ipcMain.on('recording-audio-started', (_event, { at } = {}) => {
  if (!isRecording || !Number.isFinite(at)) return;
  // Pangtis noted before this arrived were timed from a start that was a little off (or, for
  // Auto-record, from before the seconds of audio kept from just before the first pangti).
  const shift = (recordingStartTime - at) / 1000;
  recordingEvents.forEach((e) => {
    if (!e.carried) e.t = Math.max(0, e.t + shift);
  });
  recordingStartTime = at;
});

// Every upload result is counted, for both copies, so a store that stops taking recordings shows
// up in the numbers the same day (the second copy used to fail without a trace).
ipcMain.on('recording-upload-result', (_event, result = {}) => {
  const { copy, ok, seconds, status, reason, gaveUp } = result;
  if (copy === 'hf') {
    let action = 'second-copy-succeeded';
    if (!ok) action = gaveUp ? 'second-copy-gave-up' : 'second-copy-failed';
    trackRecording(action, {
      value: ok ? '' : `${status || 0} ${String(reason || '').slice(0, 120)}`,
    });
    return;
  }
  trackRecording(ok ? 'upload-succeeded' : 'upload-failed', {
    value: Number.isFinite(seconds) ? seconds.toFixed(1) : '',
  });
});

// Where recordings wait on this computer until they are uploaded (Settings, and the upload note
// in the Record bar).
ipcMain.handle('open-recordings-folder', () => {
  fs.mkdirSync(recordingsDir, { recursive: true });
  return electron.shell.openPath(recordingsDir);
});

ipcMain.handle('get-recording-settings', () => recordingPrefs());

// Auto-record switched off in Settings: it stops waiting for pangtis, and a recording it started
// ends now (kept and uploaded). Nothing starts by itself at the next launch.
ipcMain.handle('set-recording-always-off', () => {
  store.set('recording.always', null);
  const wasAuto = isRecording && recordingAlways;
  autoArmed = null;
  if (wasAuto) toggleRecording({}, { auto: true, reason: 'switched-off' });
  sendArmed();
  return recordingPrefs();
});

ipcMain.handle('save-recording-settings', (_event, { gurdwaraName } = {}) => {
  const wasReady = recordingReady();
  // An empty name is not saved: the last name given stays.
  if (typeof gurdwaraName === 'string' && gurdwaraName.trim()) {
    store.set('recording.gurdwaraName', gurdwaraName.trim());
  }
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
  if (!payload || payload.event !== 'verse' || payload.verseId == null) return;
  if (!isRecording) {
    // Auto-record is waiting: the first pangti starts the recording.
    if (!autoArmed || !recordingReady()) return;
    toggleRecording(autoArmed, { auto: true });
  }
  lastVerseAt = Date.now();

  recordingEvents.push({
    verseId: payload.verseId,
    t: Math.max(0, (Date.now() - recordingStartTime) / 1000),
  });
});

ipcMain.on('deleteToken', () => {
  deleteToken();
});

io.on('connection', (socket) => {
  updateOverlayVars();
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
});

ipcMain.on('update-global-setting', (event, setting) => {
  mainWindow.webContents.send('update-global-setting', setting);
});

ipcMain.on('set-user-setting', (event, settingChanger) => {
  mainWindow.webContents.send('set-user-setting', settingChanger);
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
