const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createRecorder, createResampler, prune, RATE, PART_SECONDS } = require('./recorder');

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'vf-rec-'));
const tone = (n, value = 0.5) => new Float32Array(n).fill(value);
const sessions = (root) => fs.readdirSync(root).map((d) => path.join(root, d));

test('nothing is written until a chunk is pushed', () => {
  const root = path.join(tmp(), 'recordings');
  const rec = createRecorder({ root });
  assert.strictEqual(rec.recording(), false);
  assert.strictEqual(fs.existsSync(root), false);
  rec.stop(); // a stop with nothing running is harmless
  assert.strictEqual(fs.existsSync(root), false);
});

test('a recording is a 16 kHz mono 16-bit WAV with a session file', () => {
  const root = tmp();
  const rec = createRecorder({ root });
  assert.strictEqual(rec.push(tone(48000), 48000, { feature: '1.2.3', session: 7 }), true);
  assert.strictEqual(rec.push(tone(48000), 48000), true);
  assert.strictEqual(rec.recording(), true);
  rec.stop();
  assert.strictEqual(rec.recording(), false);

  const [dir] = sessions(root);
  const wav = fs.readFileSync(path.join(dir, 'audio-000.wav'));
  assert.strictEqual(wav.toString('ascii', 0, 4), 'RIFF');
  assert.strictEqual(wav.readUInt16LE(22), 1);
  assert.strictEqual(wav.readUInt32LE(24), RATE);
  assert.strictEqual(wav.readUInt16LE(34), 16);
  assert.strictEqual(wav.readUInt32LE(40), wav.length - 44); // the header says what is there
  assert.strictEqual((wav.length - 44) / 2, 2 * RATE); // two seconds in, two seconds out
  assert.strictEqual(wav.readInt16LE(44 + 2000), Math.round(0.5 * 32767));

  const info = JSON.parse(fs.readFileSync(path.join(dir, 'session.json'), 'utf8'));
  assert.strictEqual(info.seconds, 2);
  assert.strictEqual(info.feature, '1.2.3');
  assert.strictEqual(info.session, 7);
  assert.ok(info.startedAt && info.endedAt);
  // Only times, versions and the session id: nothing about the person or the computer.
  assert.deepStrictEqual(Object.keys(info).sort(), [
    'endedAt',
    'feature',
    'sampleRate',
    'seconds',
    'session',
    'startedAt',
  ]);
});

test('the sample position carries across chunks of any size', () => {
  const resample = createResampler(44100);
  let samples = 0;
  for (let i = 0; i < 100; i += 1) samples += resample(tone(441)).length / 2;
  assert.ok(Math.abs(samples - RATE) <= 1); // one second of 44.1 kHz is one second of 16 kHz
});

test('a long recording is split into parts, each a whole WAV', () => {
  const root = tmp();
  const rec = createRecorder({ root });
  const chunk = tone(RATE * 10);
  for (let s = 0; s < PART_SECONDS + 20; s += 10) rec.push(chunk, RATE);
  rec.stop();
  const [dir] = sessions(root);
  const parts = fs
    .readdirSync(dir)
    .filter((f) => f.endsWith('.wav'))
    .sort();
  assert.deepStrictEqual(parts, ['audio-000.wav', 'audio-001.wav']);
  const first = fs.readFileSync(path.join(dir, parts[0]));
  assert.strictEqual(first.readUInt32LE(40), PART_SECONDS * RATE * 2);
});

test('no recording starts when the disk is low, and it is tried again later', () => {
  const root = tmp();
  let free = 1e9;
  let clock = 0;
  const rec = createRecorder({ root, freeBytes: () => free, now: () => clock });
  assert.strictEqual(rec.push(tone(1600), RATE), false);
  assert.deepStrictEqual(fs.readdirSync(root), []);
  free = 50e9;
  assert.strictEqual(rec.push(tone(1600), RATE), false); // not retried on every chunk
  clock += 61000;
  assert.strictEqual(rec.push(tone(1600), RATE), true);
  rec.stop();
});

test('a new microphone rate starts a new recording', () => {
  const root = tmp();
  let clock = Date.UTC(2026, 0, 1);
  const rec = createRecorder({ root, now: () => clock });
  rec.push(tone(48000), 48000);
  clock += 5000;
  rec.push(tone(44100), 44100);
  rec.stop();
  assert.strictEqual(sessions(root).length, 2);
});

test('the oldest recordings go once the folder is over its limit; the live one stays', () => {
  const root = tmp();
  ['2026-01-01', '2026-01-02', '2026-01-03'].forEach((d) => {
    fs.mkdirSync(path.join(root, d));
    fs.writeFileSync(path.join(root, d, 'audio-000.wav'), Buffer.alloc(1000));
  });
  prune(root, path.join(root, '2026-01-01'), 2500);
  assert.deepStrictEqual(fs.readdirSync(root).sort(), ['2026-01-01', '2026-01-03']);
});
