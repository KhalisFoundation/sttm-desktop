// Opt-in recording of the sound Khalis Autopilot listens to, to help improve it.
//  - Off unless the sevadaar turns on Settings > Other Options > "Record audio to improve
//    Khalis Autopilot". Runs only while Khalis Autopilot is running: the caller pushes the very
//    chunks Autopilot hears, so nothing is recorded when it is stopped.
//  - Saved on this computer only, under <userData>/voice-follow/recordings/<start time>/ as
//    16 kHz mono WAV parts, with a small session.json (times, versions, the session id that
//    events.jsonl uses). No names, no computer details. Nothing here sends anything.
//  - Never fills the disk: no new recording below MIN_FREE_START free, a running one stops
//    below MIN_FREE_RUN, and the oldest recordings go once the folder is over KEEP_BYTES.
const fs = require('fs');
const path = require('path');

const RATE = 16000;
const PART_SECONDS = 300;
const HEADER_EVERY_SECONDS = 10; // a crash leaves a part that still opens, short by at most this
const KEEP_BYTES = 5e9;
const MIN_FREE_START = 2e9;
const MIN_FREE_RUN = 1e9;
const RETRY_MS = 60000; // after a refused start (disk low, folder not writable), try again this late

const wavHeader = (samples) => {
  const b = Buffer.alloc(44);
  b.write('RIFF', 0);
  b.writeUInt32LE(36 + samples * 2, 4);
  b.write('WAVE', 8);
  b.write('fmt ', 12);
  b.writeUInt32LE(16, 16);
  b.writeUInt16LE(1, 20); // PCM
  b.writeUInt16LE(1, 22); // mono
  b.writeUInt32LE(RATE, 24);
  b.writeUInt32LE(RATE * 2, 28);
  b.writeUInt16LE(2, 32);
  b.writeUInt16LE(16, 34);
  b.write('data', 36);
  b.writeUInt32LE(samples * 2, 40);
  return b;
};

// Float PCM at any rate to 16-bit PCM at 16 kHz. Each output sample is the mean of the input
// samples it covers (which also keeps sound above 8 kHz from folding into the speech band);
// the position carries over between chunks, so chunk edges leave no click.
function createResampler(fromRate) {
  const step = fromRate / RATE;
  let pos = 0;
  let sum = 0;
  let n = 0;
  return (pcm) => {
    const out = Buffer.alloc(Math.ceil((pcm.length + n) / step + 1) * 2);
    let at = 0;
    for (let i = 0; i < pcm.length; i += 1) {
      sum += pcm[i];
      n += 1;
      pos += 1;
      if (pos >= step) {
        const v = Math.max(-1, Math.min(1, sum / n));
        out.writeInt16LE(Math.round(v < 0 ? v * 32768 : v * 32767), at);
        at += 2;
        pos -= step;
        sum = 0;
        n = 0;
      }
    }
    return out.subarray(0, at);
  };
}

const sizeOf = (full) => {
  try {
    const st = fs.statSync(full);
    if (!st.isDirectory()) return st.size;
    return fs.readdirSync(full).reduce((a, f) => a + sizeOf(path.join(full, f)), 0);
  } catch (_) {
    return 0;
  }
};

const diskFree = (dir) => {
  try {
    const s = fs.statfsSync(dir);
    return s.bavail * s.bsize;
  } catch (_) {
    return Infinity; // unknown: do not block recording on it
  }
};

// Oldest recordings go until the folder is within `keep` bytes; `live` is never touched.
function prune(root, live, keep = KEEP_BYTES) {
  let dirs;
  try {
    dirs = fs
      .readdirSync(root)
      .map((id) => path.join(root, id))
      .filter((d) => d !== live && fs.statSync(d).isDirectory())
      .sort(); // names are start times: oldest first
  } catch (_) {
    return;
  }
  let total = sizeOf(root);
  dirs.forEach((d) => {
    if (total <= keep) return;
    const size = sizeOf(d);
    fs.rmSync(d, { recursive: true, force: true });
    total -= size;
  });
}

// root: the recordings folder. freeBytes and now can be replaced in tests.
function createRecorder({ root, freeBytes = diskFree, now = Date.now, keepBytes = KEEP_BYTES }) {
  let S = null; // the recording in progress
  let refusedAt = -Infinity;

  const writeSession = (extra = {}) => {
    fs.writeFileSync(
      path.join(S.dir, 'session.json'),
      JSON.stringify({ ...S.meta, seconds: Math.round(S.total / RATE), ...extra }, null, 1),
    );
  };

  const closePart = () => {
    if (!S || S.fd == null) return;
    fs.writeSync(S.fd, wavHeader(S.samples), 0, 44, 0);
    fs.closeSync(S.fd);
    S.fd = null;
  };

  const openPart = () => {
    const name = `audio-${String(S.part).padStart(3, '0')}.wav`;
    S.fd = fs.openSync(path.join(S.dir, name), 'w');
    fs.writeSync(S.fd, wavHeader(0));
    S.samples = 0;
    S.headerAt = 0;
    S.part += 1;
  };

  const stop = () => {
    if (!S) return;
    try {
      closePart();
      writeSession({ endedAt: new Date(now()).toISOString() });
    } catch (_) {
      /* never disturb the sevadaar */
    }
    S = null;
  };

  const start = (sampleRate, meta) => {
    if (now() - refusedAt < RETRY_MS) return false;
    try {
      fs.mkdirSync(root, { recursive: true });
      if (freeBytes(root) < MIN_FREE_START) throw new Error('disk low');
      prune(root, null, keepBytes);
      const startedAt = new Date(now()).toISOString();
      const dir = path.join(root, startedAt.replace(/[:.]/g, '-'));
      fs.mkdirSync(dir, { recursive: true });
      S = {
        dir,
        sampleRate,
        resample: createResampler(sampleRate),
        meta: { startedAt, sampleRate: RATE, ...meta },
        part: 0,
        fd: null,
        samples: 0,
        headerAt: 0,
        total: 0,
      };
      openPart();
      writeSession();
      return true;
    } catch (_) {
      S = null;
      refusedAt = now();
      return false;
    }
  };

  // One chunk of what Khalis Autopilot hears (mono float PCM). Returns whether it was recorded.
  const push = (pcm, sampleRate, meta = {}) => {
    if (!pcm || !pcm.length || !sampleRate) return !!S;
    if (S && S.sampleRate !== sampleRate) stop(); // the microphone changed: a new recording
    if (!S && !start(sampleRate, meta)) return false;
    try {
      const bytes = S.resample(pcm);
      if (bytes.length) fs.writeSync(S.fd, bytes);
      S.samples += bytes.length / 2;
      S.total += bytes.length / 2;
      if (S.samples - S.headerAt >= HEADER_EVERY_SECONDS * RATE) {
        fs.writeSync(S.fd, wavHeader(S.samples), 0, 44, 0);
        S.headerAt = S.samples;
      }
      if (S.samples >= PART_SECONDS * RATE) {
        closePart();
        if (freeBytes(root) < MIN_FREE_RUN) throw new Error('disk low');
        prune(root, S.dir, keepBytes);
        openPart();
        writeSession();
      }
      return true;
    } catch (_) {
      stop();
      refusedAt = now();
      return false;
    }
  };

  return { push, stop, recording: () => !!S, dir: () => (S ? S.dir : null) };
}

module.exports = { createRecorder, createResampler, prune, RATE, PART_SECONDS, KEEP_BYTES };
