// The app's one upload queue (upload-queue.js), wired to this build's keys and to the main
// process, which counts every upload result. The recorder feeds it; the Record bar and Settings
// read its status.
const { ipcRenderer } = require('electron');
const azure = require('./azure-upload');
const hf = require('./hf-upload');
// The Shadower's Azure container and its append-only key, injected at build (VF_UPLOAD_SAS),
// and the Hugging Face write token for the second copy (VF_HF_TOKEN).
const config = require('../addons/voice-follow/shadow/config');
const { createQueue } = require('./upload-queue');

let activeDir = null; // the recording being made: never touched until it has stopped
// Parts that have just closed and whose files (session.json's audio health) are still being
// finished: not uploaded until released.
const held = new Set();

const queue = createQueue({
  azure,
  hf,
  config,
  report: (event) => ipcRenderer.send('recording-upload-result', event),
  online: () => typeof navigator === 'undefined' || navigator.onLine !== false,
  busy: (dir) => dir === activeDir || held.has(dir),
  // Any answer at all from the main store's address means the internet works.
  reachable: async () => {
    const stopper = new AbortController();
    const timer = setTimeout(() => stopper.abort(), 10000);
    try {
      await fetch(new URL(config.UPLOAD_URL).origin, {
        method: 'HEAD',
        mode: 'no-cors',
        cache: 'no-store',
        signal: stopper.signal,
      });
      return true;
    } catch (_) {
      return false;
    } finally {
      clearTimeout(timer);
    }
  },
});

module.exports = {
  queue,
  getActive: () => activeDir,
  setActive(dir) {
    activeDir = dir;
    queue.refresh();
  },
  hold: (dir) => held.add(dir),
  release: (dir) => held.delete(dir),
};
