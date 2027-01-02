// Where the speech model's large file is, and getting it. The installer carries only the small files of a
// model pack (speech-model.js); the large one (model-files.js) is downloaded the first time it is needed,
// into the user's data folder, where it stays for every later start and app update. A download that is
// interrupted goes on from where it stopped, also after the app was closed.
const fs = require('fs');
const path = require('path');
const https = require('https');
const os = require('os');
const crypto = require('crypto');
const { pipeline } = require('stream');
const speechModel = require('./speech-model');

const MISSING_MESSAGE = 'Please install SikhiToTheMax again.';
const TRIES = 4; // in a row without a single new byte
const RETRY_MS = 2000;
const SILENT_MS = 30000; // a connection that brings nothing for this long is given up
const MAX_REDIRECTS = 5;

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

const sizeOf = (file) => {
  try {
    return fs.statSync(file).size;
  } catch (_) {
    return 0;
  }
};
const remove = (file) => {
  try {
    fs.unlinkSync(file);
  } catch (_) {
    /* not there */
  }
};
const wait = (ms) =>
  new Promise((ok) => {
    setTimeout(ok, ms);
  });
const sha256Of = (file) =>
  new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha256');
    fs.createReadStream(file)
      .on('data', (chunk) => hash.update(chunk))
      .on('error', reject)
      .on('end', () => resolve(hash.digest('hex')));
  });

// One connection: adds what is missing of `part`, from byte `from` on. An error marked `final` will not
// get better by asking again.
function pull(url, part, from, onBytes, redirects = 0) {
  return new Promise((resolve, reject) => {
    const stop = (message, final = false) => reject(Object.assign(new Error(message), { final }));
    const headers = from ? { Range: `bytes=${from}-` } : {};
    const req = https.get(url, { headers }, (res) => {
      const { statusCode } = res;
      if ([301, 302, 303, 307, 308].includes(statusCode) && res.headers.location) {
        res.resume();
        const next = new URL(res.headers.location, url); // the address may be a relative one
        if (redirects >= MAX_REDIRECTS || next.protocol !== 'https:') stop('bad redirect', true);
        else pull(next.href, part, from, onBytes, redirects + 1).then(resolve, reject);
        return;
      }
      if (statusCode !== 200 && statusCode !== 206) {
        res.resume();
        if (statusCode === 416) remove(part); // what is on disk does not fit the file: start again
        stop(`HTTP ${statusCode}`, [401, 403, 404, 410].includes(statusCode));
        return;
      }
      // 200 to a request for the rest: this server sends the whole file again.
      let at = statusCode === 206 ? from : 0;
      res.on('data', (chunk) => {
        at += chunk.length;
        onBytes(at);
      });
      pipeline(res, fs.createWriteStream(part, { flags: at ? 'a' : 'w' }), (e) => {
        if (e) reject(Object.assign(e, { final: ['ENOSPC', 'EACCES', 'EPERM'].includes(e.code) }));
        else resolve();
      });
    });
    req.setTimeout(SILENT_MS, () => req.destroy(new Error('the connection went silent')));
    req.on('error', reject);
  });
}

async function fetchFile({ url, bytes, sha256 }, dest, onBytes) {
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  const part = `${dest}.part`;
  let failures = 0;
  /* eslint-disable no-await-in-loop */
  while (sizeOf(part) < bytes) {
    const from = sizeOf(part);
    try {
      await pull(url, part, from, onBytes);
      if (sizeOf(part) <= from) throw new Error('nothing was sent');
      failures = 0;
    } catch (e) {
      failures = sizeOf(part) > from ? 1 : failures + 1;
      if (e.final || failures >= TRIES) throw e;
      await wait(RETRY_MS * failures);
    }
  }
  /* eslint-enable no-await-in-loop */
  if (sizeOf(part) !== bytes || (await sha256Of(part)) !== sha256) {
    remove(part);
    throw new Error('the downloaded file did not verify');
  }
  fs.renameSync(part, dest);
  return dest;
}

// file -> its download: two that need the same file share one, and both are told how far it is.
const running = new Map();
const bytesAt = new Map(); // file -> how much of it is here, while it downloads
function download(source, dest, onBytes = null) {
  if (!running.has(dest)) {
    const watchers = new Set();
    const done = fetchFile(source, dest, (at) => {
      bytesAt.set(dest, at);
      watchers.forEach((fn) => fn(at));
    }).finally(() => {
      running.delete(dest);
      bytesAt.delete(dest);
    });
    running.set(dest, { done, watchers });
  }
  const { done, watchers } = running.get(dest);
  if (onBytes) watchers.add(onBytes);
  return done;
}

// The download of a speech model as the panel shows it: null, or { percent, mb, totalMb }.
let progress = null;
const listeners = new Set();
const show = (next) => {
  if (next && progress && next.percent === progress.percent) return;
  progress = next;
  listeners.forEach((fn) => fn(progress));
};
const downloading = () => progress;
// Told at every new whole percent, and with null at the end. Returns the unsubscribe.
function onDownload(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}
const MB = 1e6;
const progressAt = (done, bytes) => ({
  percent: Math.min(100, Math.floor((done / bytes) * 100)),
  mb: Math.round(done / MB),
  totalMb: Math.round(bytes / MB),
});

// One large file as the download screen lists it: { state, percent, mb, totalMb }, state 'done' (here),
// 'downloading' or 'waiting'.
const fileState = (dest, bytes, here) => {
  if (here) return { state: 'done', ...progressAt(bytes, bytes) };
  const state = running.has(dest) ? 'downloading' : 'waiting';
  return { state, ...progressAt(bytesAt.get(dest) || 0, bytes) };
};

// The SHA-256 in the name: an app update with another model never takes the old file for the new one.
const nameOf = ({ file, sha256 }) => `${sha256.slice(0, 12)}-${file}`;
const modelsDir = () => path.join(modelDir(), 'models');
const pathOf = (model) =>
  model.onnx || (model.download ? path.join(modelsDir(), nameOf(model.download)) : null);

function isReady(model = speechModel.active()) {
  const file = pathOf(model);
  if (!file) return false;
  // A file gets its name only after it was verified, so its size is enough here.
  return model.onnx ? fs.existsSync(file) : sizeOf(file) === model.download.bytes;
}

// A speech model's large file as the download screen lists it (fileState); one that came with the
// install is here.
const fileOf = (model) =>
  model.download
    ? fileState(pathOf(model), model.download.bytes, isReady(model))
    : { state: 'done', percent: 100, mb: 0, totalMb: 0 };

// The speech models of this version whose large file is not part of the install.
const downloadable = () =>
  [speechModel.active(), speechModel.stream()].filter((m) => m && m.download);

// What is still to be downloaded of all of them, in MB (0 = nothing).
const downloadMb = () =>
  downloadable()
    .filter((m) => !isReady(m))
    .reduce((mb, m) => mb + Math.round(m.download.bytes / MB), 0);

// The files of models that an earlier version of the app used.
function removeOldModels() {
  const wanted = downloadable().map((m) => nameOf(m.download));
  try {
    fs.readdirSync(modelsDir())
      .filter((name) => !wanted.some((w) => name === w || name === `${w}.part`))
      .forEach((name) => remove(path.join(modelsDir(), name)));
  } catch (_) {
    /* they only take space */
  }
}

// A download that failed, in words for the panel.
const problem = (e) => {
  let why = `Check the internet connection (${e.message}), then press Start again: it goes on from where it stopped.`;
  if (e.code === 'ENOSPC') why = 'There is not enough free space on this computer.';
  else if (e.final) why = `The download server refused it (${e.message}). Please try again later.`;
  return Object.assign(new Error(`the voice model could not be downloaded. ${why}`), {
    code: 'MODEL_DOWNLOAD',
  });
};

// The path of the model's large file, downloaded first if it is not here yet; otherwise a clear reason
// (shown by Khalis Autopilot).
async function ensureModel(model = speechModel.active()) {
  const file = pathOf(model);
  if (isReady(model)) return file;
  if (!model.download) {
    const reason = model.missing || `the speech model file is missing: ${file}`;
    throw new Error(`${reason}. ${MISSING_MESSAGE}`);
  }
  const { bytes } = model.download;
  show(progressAt(sizeOf(`${file}.part`), bytes));
  try {
    await download(model.download, file, (done) => show(progressAt(done, bytes)));
  } catch (e) {
    throw problem(e);
  } finally {
    show(null);
  }
  removeOldModels();
  return file;
}

// Every model that is not here yet, whichever one runs, so that changing between them never has to wait
// for a download. Quiet: the panel shows a download only when somebody waits for it (ensureModel).
async function fetchAll() {
  const missing = downloadable().filter((m) => !isReady(m));
  for (let k = 0; k < missing.length; k += 1) {
    // One at a time: Autopilot may be listening meanwhile.
    // eslint-disable-next-line no-await-in-loop
    await download(missing[k].download, pathOf(missing[k]));
  }
  if (missing.length) removeOldModels();
}

// The engine could not open a downloaded file: if the disk no longer holds what was verified, take it
// away, so that the next Start downloads it again.
async function removeIfDamaged(model) {
  if (model.onnx || !model.download) return;
  const file = pathOf(model);
  const sum = await sha256Of(file).catch(() => null);
  if (sum !== model.download.sha256) remove(file);
}

module.exports = {
  ensureModel,
  fetchAll,
  isReady,
  downloadMb,
  downloading,
  onDownload,
  removeIfDamaged,
  fileState,
  fileOf,
  modelDir,
  download,
};
