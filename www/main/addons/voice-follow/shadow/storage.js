// Keeps the shadow recordings from filling the laptop. Uncompressed audio is ~115 MB per hour,
// so local audio is deleted as soon as Azure has the whole session, and recording holds off when
// the disk is low. Nothing that has not reached Azure is ever deleted.
//   - Azure has every file of the session: the audio goes; the small logs stay.
//   - Older versions also built a copy of every recording for Hugging Face, in the session's hf/
//     folder, and tried it again every 2 minutes when it failed, which could freeze the window.
//     That copy is no longer made; what is left of it is removed.
//   - Free disk below SHADOW_MIN_FREE_START_BYTES: no new session starts; below
//     SHADOW_MIN_FREE_RUN_BYTES a running session stops.
const fs = require('fs');
const path = require('path');
const { SHADOW_MIN_FREE_START_BYTES, SHADOW_MIN_FREE_RUN_BYTES } = require('./config');

const readJson = (f, d) => {
  try {
    return JSON.parse(fs.readFileSync(f, 'utf8'));
  } catch (_) {
    return d;
  }
};

function freeBytes(dir) {
  try {
    const s = fs.statfsSync(dir);
    return s.bavail * s.bsize;
  } catch (_) {
    return Infinity; // unknown: do not block recording on it
  }
}
const canStart = (dir) => freeBytes(dir) >= SHADOW_MIN_FREE_START_BYTES;
const mustStop = (dir) => freeBytes(dir) < SHADOW_MIN_FREE_RUN_BYTES;

const isAudio = (f) => /^audio-(pre|\d+)\.(wav|webm)$/.test(f);

// Every file of the session is on Azure at its current size (never so before the first upload,
// as for a session folder that was only just made).
function onAzure(dir) {
  const done = readJson(path.join(dir, 'uploaded.json'), null);
  if (!done) return false;
  try {
    return fs
      .readdirSync(dir)
      .filter((f) => f !== 'uploaded.json' && fs.statSync(path.join(dir, f)).isFile())
      .every((f) => done[f] === fs.statSync(path.join(dir, f)).size);
  } catch (_) {
    return false;
  }
}

function dropAudio(dir) {
  fs.readdirSync(dir)
    .filter(isAudio)
    .forEach((f) => fs.rmSync(path.join(dir, f), { force: true }));
  fs.writeFileSync(
    path.join(dir, 'audio-removed.json'),
    JSON.stringify({ at: new Date().toISOString() }, null, 1),
  );
}

// Sessions that could not be cleared, so each is logged once and not every minute.
const stuck = new Set();

function clear(d, log) {
  const copy = path.join(d, 'hf');
  if (fs.existsSync(copy)) fs.rmSync(copy, { recursive: true, force: true });
  if (!fs.readdirSync(d).some(isAudio) || !onAzure(d)) return;
  dropAudio(d);
  log(`storage: ${path.basename(d)} is on Azure, local audio removed`);
}

// Run every upload tick. `live` is the session being recorded (never touched). A session that
// cannot be cleared now (on Windows, a file another program holds open) is tried again next
// tick and does not hold back the others.
function sweep(root, live, log = () => {}) {
  if (!root || !fs.existsSync(root)) return;
  fs.readdirSync(root)
    .map((id) => path.join(root, id))
    .filter((d) => d !== live && fs.statSync(d).isDirectory())
    .forEach((d) => {
      try {
        clear(d, log);
        stuck.delete(d);
      } catch (e) {
        if (!stuck.has(d)) log(`storage: ${path.basename(d)} not cleared yet: ${e.message}`);
        stuck.add(d);
      }
    });
}

module.exports = { sweep, canStart, mustStop, freeBytes, onAzure };
