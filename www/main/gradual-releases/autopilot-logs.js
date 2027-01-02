// Sends Khalis Autopilot's logs to Khalis Foundation through the STTM API (what is sent, and why the app
// needs no key: addons/voice-follow/logUpload.js). Runs a little after the app opens and then every
// EVERY_MS, in the background; a pass that fails is tried again at the next one.
import { AUTOPILOT_UPLOAD_LINK_API } from '../common/constants/api-urls';
import { testCountryHeaders } from './config';
import { createUploader, isUploadUrl } from '../addons/voice-follow/logUpload';
import { detailsOf } from '../addons/voice-follow/accessRequest';

const fs = require('fs');
const os = require('os');
const path = require('path');
const remote = require('@electron/remote');

const FIRST_MS = 60 * 1000;
const EVERY_MS = 10 * 60 * 1000;
const TIMEOUT_MS = 60 * 1000;
const READ_BYTES = 64e6; // of a log larger than this, its end is read
const TYPES = { 'session.json': 'application/json', 'events.jsonl': 'application/x-ndjson' };

const dir = () => path.join(remote.app.getPath('userData'), 'voice-follow');

// A file's text, or the end of it when it is very large ('' when it is not there).
const readEnd = (file) => {
  try {
    const { size } = fs.statSync(file);
    if (size <= READ_BYTES) return fs.readFileSync(file, 'utf8');
    const fd = fs.openSync(file, 'r');
    try {
      const buffer = Buffer.alloc(READ_BYTES);
      fs.readSync(fd, buffer, 0, READ_BYTES, size - READ_BYTES);
      const text = buffer.toString('utf8');
      return text.slice(text.indexOf('\n') + 1);
    } finally {
      fs.closeSync(fd);
    }
  } catch (_) {
    return '';
  }
};

const readJson = (file) => {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (_) {
    return null;
  }
};

const withTimeout = async (url, options) => {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    const response = await fetch(url, { ...options, signal: controller.signal, cache: 'no-store' });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    return response;
  } finally {
    clearTimeout(timer);
  }
};

const link = async (ask) => {
  const response = await withTimeout(AUTOPILOT_UPLOAD_LINK_API, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...testCountryHeaders() },
    body: JSON.stringify(ask),
  });
  const { url } = await response.json();
  if (!isUploadUrl(url)) throw new Error('no upload address');
  return url;
};

const put = (url, file, text) =>
  withTimeout(url, {
    method: 'PUT',
    headers: { 'content-type': TYPES[file] || 'text/plain', 'x-ms-blob-type': 'BlockBlob' },
    body: text,
  });

// The kind of computer, for "is it fast enough": no computer name, no login name.
const machine = () => {
  const cpus = os.cpus() || [];
  return {
    platform: process.platform,
    arch: process.arch,
    os: os.release(),
    cpuModel: cpus.length ? cpus[0].model : null,
    cpus: cpus.length,
    ramGb: Math.round(os.totalmem() / 2 ** 30),
  };
};

const channel = () => {
  if (process.env.NODE_ENV === 'development') return 'dev';
  return remote.app.getVersion().includes('alpha') ? 'alpha' : 'release';
};

let started = false;

/**
 * Start sending the logs, once per app run. Nothing is sent before the details are given (their id names
 * this computer), or in a development run that shows a test level (STTM_TEST_AUTOPILOT).
 *
 * @param {{store: object, requestKey: string}} where The electron store and its key of the saved details
 */
export const startLogUpload = ({ store, requestKey }) => {
  if (started) return;
  if (process.env.NODE_ENV === 'development' && process.env.STTM_TEST_AUTOPILOT) return;
  started = true;
  const stateFile = () => path.join(dir(), 'upload-state.json');
  const upload = createUploader({
    readEvents: () => readEnd(path.join(dir(), 'events.jsonl')),
    readErrors: () => readEnd(path.join(dir(), 'shadow', 'errors.log')),
    readState: () => readJson(stateFile()),
    writeState: (state) => fs.writeFileSync(stateFile(), JSON.stringify(state)),
    facts: () => {
      const saved = store.get(requestKey);
      if (!saved || !saved.id || !saved.filledAt) return null;
      const { gurdwara, sevadaar } = detailsOf(saved);
      return {
        device: saved.id,
        tester: { gurdwara, name: sevadaar },
        machine: machine(),
        channel: channel(),
      };
    },
    link,
    put,
    now: Date.now,
  });
  const pass = () => upload().catch(() => {}); // no internet, or the server said no: the next pass
  setTimeout(pass, FIRST_MS);
  setInterval(pass, EVERY_MS);
};
