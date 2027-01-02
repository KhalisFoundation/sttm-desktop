// Turns a session's recorded audio segments (Opus in WebM, written by MediaRecorder) into
// one 16 kHz mono 16-bit FLAC file, the form the team's Hugging Face datasets use: the same
// samples as a WAV, in less space. Runs in the renderer (Web Audio decodes and resamples); one
// segment at a time, so a two-hour service never needs more than a few MB of memory at once.
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const RATE = 16000;

const LEVEL = 5; // libFLAC's default compression
// Samples encoded in one go; the screen gets its turn in between (this is the renderer's thread).
const CHUNK = RATE * 10;
const INFO = 8; // STREAMINFO starts after "fLaC" and its block header

const libflac = () =>
  new Promise((resolve) => {
    const Flac = require('./vendor/libflac'); // eslint-disable-line global-require
    if (Flac.isReady()) resolve(Flac);
    else Flac.on('ready', () => resolve(Flac));
  });

// A FLAC file written from 16-bit PCM buffers, given in order. libFLAC checks every frame it
// makes against the samples it was given. It cannot go back in the file, so the two facts known
// only at the end (sample count, MD5 of the samples) are put in the STREAMINFO block by close().
async function flacWriter(file) {
  const Flac = await libflac();
  const fd = fs.openSync(file, 'w');
  const md5 = crypto.createHash('md5');
  let samples = 0;
  let failed = null;
  const enc = Flac.create_libflac_encoder(RATE, 1, 16, LEVEL, 0, true);
  const write = (bytes) => {
    try {
      fs.writeSync(fd, bytes);
    } catch (e) {
      failed = failed || e; // thrown by check(), outside libFLAC
    }
  };
  const check = (ok) => {
    if (failed) throw failed;
    if (!ok) throw new Error(`flac: encoder state ${Flac.FLAC__stream_encoder_get_state(enc)}`);
  };
  const free = () => {
    Flac.FLAC__stream_encoder_delete(enc);
    fs.closeSync(fd);
  };
  try {
    check(enc !== 0 && Flac.init_encoder_stream(enc, write) === 0);
  } catch (e) {
    free();
    throw e;
  }
  return {
    async write(pcm) {
      md5.update(pcm);
      const n = pcm.length / 2;
      for (let at = 0; at < n; at += CHUNK) {
        const x = new Int32Array(Math.min(CHUNK, n - at));
        for (let i = 0; i < x.length; i += 1) x[i] = pcm.readInt16LE((at + i) * 2);
        check(Flac.FLAC__stream_encoder_process_interleaved(enc, x, x.length));
        // eslint-disable-next-line no-await-in-loop
        await new Promise((resolve) => {
          setTimeout(resolve, 0);
        });
      }
      samples += n;
    },
    // Finishes the file and returns its number of samples.
    close() {
      check(Flac.FLAC__stream_encoder_finish(enc));
      const count = Buffer.alloc(5);
      count[0] = ((16 - 1) << 4) | Math.floor(samples / 2 ** 32); // eslint-disable-line no-bitwise
      count.writeUInt32BE(samples % 2 ** 32, 1);
      fs.writeSync(fd, count, 0, 5, INFO + 13);
      fs.writeSync(fd, md5.digest(), 0, 16, INFO + 18);
      return samples;
    },
    free,
  };
}

// The length of a finished file from flacWriter, in seconds.
function flacSeconds(file) {
  const b = Buffer.alloc(INFO + 18);
  const fd = fs.openSync(file, 'r');
  fs.readSync(fd, b, 0, b.length, 0);
  fs.closeSync(fd);
  return ((b[INFO + 13] % 16) * 2 ** 32 + b.readUInt32BE(INFO + 14)) / RATE;
}

async function decode(file) {
  const raw = fs.readFileSync(file);
  const ctx = new OfflineAudioContext(1, 1, RATE); // decodeAudioData resamples to RATE
  const audio = await ctx.decodeAudioData(
    raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength),
  );
  const ch = audio.getChannelData(0);
  const out = Buffer.alloc(ch.length * 2);
  for (let i = 0; i < ch.length; i += 1) {
    const v = Math.max(-1, Math.min(1, ch[i]));
    out.writeInt16LE(Math.round(v < 0 ? v * 32768 : v * 32767), i * 2);
  }
  return out;
}

// The PCM samples of a WAV segment at 16 kHz: copied as they are when the file is already
// 16 kHz mono 16-bit (what pcm.js writes), decoded and resampled otherwise.
async function wavPcm(file) {
  const raw = fs.readFileSync(file);
  const rate = raw.length >= 44 ? raw.readUInt32LE(24) : 0;
  const ch = raw.length >= 44 ? raw.readUInt16LE(22) : 0;
  const bits = raw.length >= 44 ? raw.readUInt16LE(34) : 0;
  if (rate === RATE && ch === 1 && bits === 16) {
    const body = raw.subarray(44);
    return body.subarray(0, body.length - (body.length % 2)); // header sizes may lag a crash
  }
  return decode(file);
}

// Writes `out` (a 16 kHz mono FLAC) from the session's audio: the pre-roll first, then the
// segments in order (WAV, or WebM from older builds). Returns the duration in seconds. A
// segment that will not read (a crash mid-write) is skipped.
// kind 'mic': the laptop's own microphone instead (standby.js).
async function sessionToFlac(dir, out, kind = 'audio') {
  const files = fs.readdirSync(dir);
  const segs = [
    ...files.filter((f) => f === `${kind}-pre.wav`),
    ...files.filter((f) => new RegExp(`^${kind}-\\d+\\.(webm|wav)$`).test(f)).sort(),
  ];
  const flac = await flacWriter(`${out}.part`);
  let samples = 0;
  try {
    // eslint-disable-next-line no-restricted-syntax
    for (const f of segs) {
      let pcm = null;
      try {
        const read = f.endsWith('.wav') ? wavPcm : decode;
        // eslint-disable-next-line no-await-in-loop
        pcm = await read(path.join(dir, f));
      } catch (_) {
        pcm = null;
      }
      // eslint-disable-next-line no-await-in-loop
      if (pcm && pcm.length) await flac.write(pcm);
    }
    samples = flac.close();
  } finally {
    flac.free();
  }
  fs.renameSync(`${out}.part`, out);
  return samples / RATE;
}

module.exports = { sessionToFlac, flacSeconds, RATE };
