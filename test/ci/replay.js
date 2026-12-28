// Plays one recording through Voice Autopilot as fast as this computer can and writes what would have
// been on screen: Shabad and pangti IDs with their times, nothing heard and no Gurbani text.
//
//   VF_BANIDB_USER_DATA=<folder with the Gurbani database> \
//     node test/ci/replay.js <16 kHz mono wav> <key.json> <out.json> [next pangti speed, 0 to 8]
//
// The component, the engine, the speech model and the database are the app's own. Time is the
// recording's time, so a busy or slow machine gives the same result as a fast one.
/* eslint-disable no-console, no-underscore-dangle, global-require */
const fs = require('fs');
const path = require('path');
const Module = require('module');

const RATE = 16000;
const CHUNK = 2048; // what the app's audio worklet delivers at a time

const [wav, keyFile, out, speed] = process.argv.slice(2);
const userData = process.env.VF_BANIDB_USER_DATA;
if (!wav || !keyFile || !out || !userData) {
  console.error('usage: see the top of test/ci/replay.js');
  process.exit(2);
}

// The models are the ones a build carries (build-resources/voice-follow, test/ci/fetch_models.py).
// VF_SPEECH_MODEL would keep the speech-or-singing one from loading: it reads the same setting.
delete process.env.VF_SPEECH_MODEL;
process.env.VF_SPEECH_PICK = 'full'; // whatever this computer's speed

const started = Date.now();
const RealDate = Date;
let audioMs = 0;
global.Date = class extends RealDate {
  constructor(...args) {
    if (args.length) super(...args);
    else super(RealDate.UTC(2026, 0, 1) + audioMs);
  }

  static now() {
    return RealDate.UTC(2026, 0, 1) + audioMs;
  }
};
Object.defineProperty(performance, 'now', { value: () => audioMs, configurable: true });

// There is no Electron here: what app modules ask it for as they load.
const nothing = () => {};
const app = { getPath: () => userData, getVersion: () => 'replay', isPackaged: false };
const ipcRenderer = {
  send: nothing,
  on: nothing,
  removeListener: nothing,
  invoke: async () => null,
};
const remote = { app, require: () => ({ store: { get: () => null, set: nothing } }) };
const load = Module._load;
Module._load = function loadForReplay(request, ...rest) {
  if (request === 'electron') return { app, ipcRenderer, remote, shell: {} };
  if (request === '@electron/remote') return remote;
  return load.call(this, request, ...rest);
};

// 16-bit PCM WAV -> samples in [-1, 1)
function readWav(file) {
  const buf = fs.readFileSync(file);
  let at = 12;
  let fmt = null;
  while (at + 8 <= buf.length) {
    const id = buf.toString('ascii', at, at + 4);
    const size = Math.min(buf.readUInt32LE(at + 4), buf.length - at - 8);
    if (id === 'fmt ') {
      fmt = { channels: buf.readUInt16LE(at + 10), rate: buf.readUInt32LE(at + 12) };
    } else if (id === 'data') {
      if (!fmt || fmt.channels !== 1 || fmt.rate !== RATE) throw new Error('need 16 kHz mono');
      const pcm = new Float32Array(Math.floor(size / 2));
      for (let i = 0; i < pcm.length; i += 1) pcm[i] = buf.readInt16LE(at + 8 + i * 2) / 32768;
      return pcm;
    }
    at += 8 + size + (size % 2);
  }
  throw new Error(`${file}: no audio in it`);
}

(async () => {
  const { createDriver } = require('../voice-follow/component-driver');
  const key = JSON.parse(fs.readFileSync(keyFile, 'utf8'));
  const part = (file, { from = 0, seconds: length }) =>
    readWav(file).subarray(from * RATE, (from + length) * RATE);
  let pcm = part(wav, key);
  if (key.then) {
    // another recording right after it, such as the Kirtan after an Ardas
    const next = part(path.join(path.dirname(wav), `${key.then.clip}.wav`), key.then);
    const both = new Float32Array(pcm.length + next.length);
    both.set(pcm);
    both.set(next, pcm.length);
    pcm = both;
  }
  const events = [];
  // Ardas, katha and announcements: when Autopilot puts the screen on hold for them, and for which.
  const sessionLog = require('../../www/main/addons/voice-follow/engine/session-log');
  const { logEvent } = sessionLog;
  sessionLog.logEvent = (type, fields = {}) => {
    if (type === 'not_gurbani_hold') {
      events.push({ t: Math.round(audioMs) / 1000, type: 'hold', kind: fields.kind || null });
    }
    return logEvent(type, fields);
  };
  // The speech-or-singing classifier (Ardas, katha, announcements) works beside the rest in the app.
  // Here the recording waits for each answer, so every run gives the same result.
  const speechMusic = require('../../www/main/addons/voice-follow/engine/speech-music');
  if (!(await speechMusic.ensure())) throw new Error('the speech-or-singing model did not load');
  const { classify } = speechMusic;
  let listening = null;
  speechMusic.classify = (...args) => {
    listening = classify(...args);
    return listening;
  };
  const driver = await createDriver({
    userData,
    replay: true,
    onEvent: ({ t, type, shabadId, verseId, visible, message }) => {
      if (type === 'component-error') console.error(message);
      if (type === 'shabad' || type === 'verse' || type === 'seeking') {
        events.push({ t: Math.round(t * 1000) / 1000, type, shabadId, verseId, visible });
      }
    },
  });
  // "Next pangti speed" as the app starts with it, or the one asked for.
  const { settings } = require('../../www/configs/user-settings.json');
  require('../../www/main/addons/voice-follow/engine').setPaathEarly(
    speed === undefined ? settings['autopilot-paath-early'].initialValue : Number(speed),
  );
  await driver.start();
  for (let i = 0; i + CHUNK <= pcm.length; i += CHUNK) {
    audioMs = ((i + CHUNK) / RATE) * 1000;
    // one piece of audio at a time, as from a microphone
    // eslint-disable-next-line no-await-in-loop
    await driver.push(pcm.subarray(i, i + CHUNK), audioMs / 1000);
    if (listening) {
      await listening; // eslint-disable-line no-await-in-loop
      await new Promise(setImmediate); // eslint-disable-line no-await-in-loop
      listening = null;
    }
  }
  const seconds = pcm.length / RATE;
  fs.mkdirSync(path.dirname(path.resolve(out)), { recursive: true });
  fs.writeFileSync(out, `${JSON.stringify({ seconds, events }, null, 1)}\n`);
  const wall = (RealDate.now() - started) / 1000;
  console.log(
    `${path.basename(out, '.json')}: ${seconds.toFixed(0)} s of audio in ${wall.toFixed(0)} s`,
  );
  process.exit(0); // the model's threads would keep the process open
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
