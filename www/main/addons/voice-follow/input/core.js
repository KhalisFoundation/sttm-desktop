// What Voice Autopilot's models hear, decided sample by sample: the mixer line-in, or the laptop's
// own microphone while the line-in is too hot or silent; and a quiet input raised. Nobody touches the mixer.
//
// Too hot: the mixer sends more than the line-in can take, the tops of the wave are cut off
// (clipping), and no gain change afterwards brings them back (measured: a model reads clipped audio
// just as badly after it is turned down). So the source changes, not the level.
// Silent: the mixer is off, muted or unplugged, so there is nothing to raise. A working line-in is never
// that quiet, not even in a pause (1 Jan 2027, hall: -62 dB at the lowest, against -100 dB when dead).
// Too quiet: the level is raised towards TARGET_DB, never past CEILING_DB, held in pauses.
//
// createCore runs inside an audio worklet, which gets it as text (Function.toString), so it must
// use nothing from outside itself and no syntax Babel needs a helper for (no classes, spread or
// destructuring). autoInput.test.js runs its text on its own to keep it so.
/* eslint-disable no-param-reassign */ // audio blocks are filled in place, as worklets do

const PARAMS = {
  CLIP: 0.985, // a sample this close to full scale counts as cut off
  HOT_SHARE: 0.5, // too hot: at least this share of the last HOT_S had cut-off tops...
  HOT_S: 5,
  CLEAN_SHARE: 0.2, // ...clean again: at most this share of the last CLEAN_S, and that long on the mic
  CLEAN_S: 15, // (replayed on 9 hall recordings of 27 Dec 2026: shorter goes back and forth more)
  DEAD_DB: -80, // silent: every tenth of the last DEAD_S under this...
  DEAD_S: 15,
  ALIVE_S: 15, // ...and back only when every tenth of the last ALIVE_S was over it
  MIC_ALIVE_DB: -60, // never change to a microphone that hears nothing (muted, wrong device)
  FADE_S: 0.05, // from one source to the other
  TARGET_DB: -20, // a quiet input is raised towards this loudness...
  CEILING_DB: -3, // ...with no peak raised past this
  MAX_GAIN_DB: 30,
  UP_DB_S: 1.5,
  DOWN_DB_S: 20,
  FLOOR_DB: -70, // below this there is no sound to measure
  PAUSE_DB: 20, // this far under the recent loudness is a pause: the gain holds
  PEAK_S: 10, // the loudest peak of the last this much limits the gain
};

function createCore(rate, P) {
  const BUCKET_S = 0.1;
  const bucketLen = Math.round(rate * BUCKET_S);
  const clipMin = Math.max(3, Math.round(bucketLen * 0.0019));
  const hotLen = Math.round(P.HOT_S / BUCKET_S);
  const cleanLen = Math.round(P.CLEAN_S / BUCKET_S);
  const deadLen = Math.round(P.DEAD_S / BUCKET_S);
  const aliveLen = Math.round(P.ALIVE_S / BUCKET_S);
  const peakLen = Math.round(P.PEAK_S / BUCKET_S);
  const db = (v) => 20 * Math.log10(v + 1e-9);

  // One input: its cut-off tops, loudness and gain. A block is held back while the next one is
  // looked at, so the gain is already down when a loud one comes out.
  const makeInput = () => ({
    energy: 0,
    peak: 0,
    clips: 0,
    n: 0,
    hot: [], // 1 for each tenth of a second with cut-off tops, newest last
    peaks: [],
    levelDb: P.FLOOR_DB, // of the last tenth
    refDb: -200, // the recent loudness, falling slowly: what a pause is measured against
    loud: 0, // mean energy while there is sound
    gainDb: 0,
    held: null,
    endGain: 1,
    out: null,
  });

  const endBucket = (s) => {
    s.levelDb = db(Math.sqrt(s.energy / s.n));
    s.hot.push(s.clips >= clipMin ? 1 : 0);
    if (s.hot.length > cleanLen) s.hot.shift();
    s.refDb = Math.max(s.levelDb, s.refDb - 0.02);
    const sound = s.levelDb > P.FLOOR_DB && s.levelDb > s.refDb - P.PAUSE_DB;
    if (sound) {
      const e = s.energy / s.n;
      s.loud = s.loud ? s.loud + (e - s.loud) * 0.04 : e; // about 2.5 s
      s.peaks.push(s.peak);
      if (s.peaks.length > peakLen) s.peaks.shift();
      let top = 0;
      for (let i = 0; i < s.peaks.length; i += 1) if (s.peaks[i] > top) top = s.peaks[i];
      const want = Math.max(
        0,
        Math.min(P.TARGET_DB - db(Math.sqrt(s.loud)), P.CEILING_DB - db(top), P.MAX_GAIN_DB),
      );
      s.gainDb =
        want > s.gainDb
          ? Math.min(want, s.gainDb + P.UP_DB_S * BUCKET_S)
          : Math.max(want, s.gainDb - P.DOWN_DB_S * BUCKET_S);
    }
    s.energy = 0;
    s.peak = 0;
    s.clips = 0;
    s.n = 0;
  };

  const ceiling = Math.pow(10, P.CEILING_DB / 20); // eslint-disable-line prefer-exponentiation-operator, no-restricted-properties

  // chans: the input's channels for this block (none: silence). Leaves the block before this one,
  // raised, in s.out.
  const hear = (s, chans, n) => {
    const x = new Float32Array(n);
    const k = chans ? chans.length : 0;
    let blockPeak = 0;
    for (let i = 0; i < n; i += 1) {
      let sum = 0;
      let top = 0;
      for (let c = 0; c < k; c += 1) {
        const v = chans[c][i];
        const a = v < 0 ? -v : v;
        sum += v;
        if (a > top) top = a; // one side cut off is cut off, whatever the other side does
      }
      const m = k ? sum / k : 0;
      const am = m < 0 ? -m : m;
      x[i] = m;
      s.energy += m * m;
      if (top >= P.CLIP) s.clips += 1;
      if (am > s.peak) s.peak = am;
      if (am > blockPeak) blockPeak = am;
      s.n += 1;
      if (s.n === bucketLen) endBucket(s);
    }
    // Never below 1: an input is raised or left alone, not turned down.
    const wanted = Math.pow(10, s.gainDb / 20); // eslint-disable-line prefer-exponentiation-operator, no-restricted-properties
    const safe = blockPeak * wanted > ceiling ? Math.max(1, ceiling / blockPeak) : wanted;
    const out = s.held && s.held.x.length === n ? s.held.x : new Float32Array(n);
    const heldSafe = s.held ? s.held.safe : safe;
    const to = Math.min(heldSafe, safe);
    const from = Math.min(s.endGain, heldSafe);
    for (let i = 0; i < n; i += 1) out[i] *= from + ((to - from) * (i + 1)) / n;
    s.endGain = to;
    s.held = { x, safe };
    s.out = out;
  };

  const share = (s, len) => {
    const from = Math.max(0, s.hot.length - len);
    let sum = 0;
    for (let i = from; i < s.hot.length; i += 1) sum += s.hot[i];
    return s.hot.length ? sum / Math.min(len, s.hot.length) : 0;
  };

  const line = makeInput();
  const mic = makeInput();
  let onMic = false;
  let why = null; // on the microphone because the line-in is 'hot' or 'silent'
  let silent = 0; // tenths in a row the line-in has been silent
  let alive = 0; // tenths in a row it has not
  let stay = false; // the sevadaar said: stay on the line-in
  let hasMic = false;
  let micRefDb = -200;
  let sinceSwitch = 0; // samples
  let mix = 0; // 0 = line-in, 1 = microphone
  let checkIn = bucketLen;

  const judge = () => {
    micRefDb = Math.max(mic.levelDb, micRefDb - 0.5);
    if (line.levelDb < P.DEAD_DB) {
      silent += 1;
      alive = 0;
    } else {
      silent = 0;
      alive += 1;
    }
    if (stay) {
      onMic = false;
      why = null;
    } else if (onMic) {
      const full = sinceSwitch >= P.CLEAN_S * rate;
      const good = alive >= aliveLen && share(line, cleanLen) <= P.CLEAN_SHARE;
      if (!hasMic || (full && good)) {
        onMic = false;
        why = null;
        sinceSwitch = 0;
      }
    } else if (hasMic && micRefDb > P.MIC_ALIVE_DB) {
      if (line.hot.length >= hotLen && share(line, hotLen) >= P.HOT_SHARE) why = 'hot';
      else if (silent >= deadLen) why = 'silent';
      if (why) {
        onMic = true;
        sinceSwitch = 0;
      }
    }
  };

  return {
    // lineChans, micChans: arrays of channels of n samples (micChans null: no microphone to turn
    // to). out: n samples, one block later than the input.
    process(lineChans, micChans, out, n) {
      hasMic = !!micChans;
      hear(line, lineChans, n);
      hear(mic, micChans, n);
      const step = 1 / (P.FADE_S * rate);
      for (let i = 0; i < n; i += 1) {
        if (onMic && mix < 1) mix = Math.min(1, mix + step);
        else if (!onMic && mix > 0) mix = Math.max(0, mix - step);
        out[i] = line.out[i] * (1 - mix) + mic.out[i] * mix;
      }
      sinceSwitch += n;
      checkIn -= n;
      if (checkIn <= 0) {
        checkIn += bucketLen;
        judge();
      }
    },
    stayOnLine(on) {
      stay = on;
    },
    state() {
      const s = onMic ? mic : line;
      return {
        source: onMic ? 'mic' : 'line',
        why,
        stay,
        hotShare: share(line, hotLen),
        lineDb: line.levelDb,
        micDb: mic.levelDb,
        micHotShare: share(mic, hotLen), // the microphone's own sound is cut off too
        gainDb: s.gainDb,
      };
    },
  };
}

module.exports = { createCore, PARAMS };
