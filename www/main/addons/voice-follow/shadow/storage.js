// Keeps the shadow recordings from filling the laptop. Uncompressed audio is ~115 MB per hour,
// so local audio is deleted once it is safe, and recording holds off when the disk is low. Nothing that has not reached Azure is ever deleted.
//   - Azure has every file of the session and, in a build with a Hugging Face key, Hugging Face has
//     it too (or the store is over SHADOW_KEEP_BYTES): the audio goes; the small logs stay.
//   - The Hugging Face build files (hf/) go with it, or at once in a build without a key.
//   - Free disk below SHADOW_MIN_FREE_START_BYTES: no new session starts; below
//     SHADOW_MIN_FREE_RUN_BYTES a running session stops.
const fs = require('fs');
const path = require('path');
const {
  SHADOW_KEEP_BYTES,
  SHADOW_MIN_FREE_START_BYTES,
  SHADOW_MIN_FREE_RUN_BYTES,
} = require('./config');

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

const isAudio = (f) => /^(audio-(pre|\d+)\.(wav|webm)|mic-\d+\.wav)$/.test(f);

const sizeOf = (full) => {
  try {
    const st = fs.statSync(full);
    if (!st.isDirectory()) return st.size;
    return fs.readdirSync(full).reduce((a, f) => a + sizeOf(path.join(full, f)), 0);
  } catch (_) {
    return 0;
  }
};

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

const hfDone = (d) =>
  ['hf-pushed.json', 'hf-skipped.json'].some((f) => fs.existsSync(path.join(d, f)));

// keep: the audio waits for Hugging Face.
function clear(d, log, keep) {
  if (keep && !hfDone(d)) return;
  const copy = path.join(d, 'hf');
  if (fs.existsSync(copy)) fs.rmSync(copy, { recursive: true, force: true });
  if (!fs.readdirSync(d).some(isAudio) || !onAzure(d)) return;
  dropAudio(d);
  log(`storage: ${path.basename(d)} is on Azure, local audio removed`);
}

// Run every upload tick. `live` is the session being recorded (never touched); `hfOn`: this build has a
// Hugging Face key. A session that
// cannot be cleared now (on Windows, a file another program holds open) is tried again next
// tick and does not hold back the others.
function sweep(root, live, log = () => {}, hfOn = false) {
  if (!root || !fs.existsSync(root)) return;
  const over = () => sizeOf(root) > SHADOW_KEEP_BYTES;
  fs.readdirSync(root)
    .map((id) => path.join(root, id))
    .filter((d) => d !== live && fs.statSync(d).isDirectory())
    .sort() // oldest first
    .forEach((d) => {
      try {
        clear(d, log, hfOn && !over());
        stuck.delete(d);
      } catch (e) {
        if (!stuck.has(d)) log(`storage: ${path.basename(d)} not cleared yet: ${e.message}`);
        stuck.add(d);
      }
    });
}

module.exports = { sweep, canStart, mustStop, freeBytes, onAzure };
