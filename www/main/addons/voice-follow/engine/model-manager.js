// Where the speech model is and whether it can run. The model is the pack shipped inside the
// installer (speech-model.js); nothing is downloaded for it. The download helper below is kept for
// the small speech/singing classifier (speech-music.js).
const fs = require('fs');
const path = require('path');
const https = require('https');
const os = require('os');
const SPEECH_MODEL = require('./speech-model').active();

const MISSING_MESSAGE = 'Please install SikhiToTheMax again.';

function modelDir() {
  // Lazy require so this module is usable outside Electron (tests).
  // eslint-disable-next-line global-require
  const { app } = require('electron');
  // Electron exposes app directly in main and through remote in this renderer.
  // eslint-disable-next-line global-require
  const electronApp = app || (process.type === 'renderer' ? require('@electron/remote').app : null);
  const base = electronApp ? electronApp.getPath('userData') : path.join(os.tmpdir(), 'sttm');
  return path.join(base, 'voice-follow');
}

function modelPath() {
  return SPEECH_MODEL.onnx;
}

function isReady() {
  return !!SPEECH_MODEL.onnx && fs.existsSync(SPEECH_MODEL.onnx);
}

function download(url, dest, onProgress, redirects = 0) {
  return new Promise((resolve, reject) => {
    if (redirects > 5) {
      reject(new Error('too many redirects'));
      return;
    }
    const req = https.get(url, (res) => {
      if ([301, 302, 303, 307, 308].includes(res.statusCode) && res.headers.location) {
        res.resume();
        resolve(download(res.headers.location, dest, onProgress, redirects + 1));
        return;
      }
      if (res.statusCode !== 200) {
        res.resume();
        reject(new Error(`download failed: HTTP ${res.statusCode}`));
        return;
      }
      const total = parseInt(res.headers['content-length'] || '0', 10);
      let received = 0;
      const tmp = `${dest}.part`;
      const out = fs.createWriteStream(tmp);
      res.on('data', (chunk) => {
        received += chunk.length;
        if (onProgress && total) onProgress(received, total);
      });
      res.pipe(out);
      out.on('finish', () =>
        out.close(() => {
          try {
            fs.renameSync(tmp, dest);
            resolve(dest);
          } catch (e) {
            reject(e);
          }
        }),
      );
      out.on('error', (e) => {
        try {
          fs.unlinkSync(tmp);
        } catch (_) {
          /* A failed download may already have removed the partial file. */
        }
        reject(e);
      });
    });
    req.on('error', reject);
  });
}

// The model's path when it can run; otherwise a clear reason (shown by Khalis Autopilot).
async function ensureModel() {
  if (isReady()) return modelPath();
  const reason = SPEECH_MODEL.missing || `the speech model file is missing: ${SPEECH_MODEL.onnx}`;
  throw new Error(`${reason}. ${MISSING_MESSAGE}`);
}

module.exports = { ensureModel, isReady, modelPath, modelDir, download };
