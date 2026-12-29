// The audio of the Hugging Face copy is FLAC with exactly the samples that were recorded.
// Run with: node --test www/main/addons/voice-follow/shadow/flac.test.js
const { describe, it, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { sessionToFlac, flacSeconds, RATE } = require('./flac');
const { header } = require('../../../data-recording/pcm');
const Flac = require('./vendor/libflac');

// Tones, noise, silence and full scale: `seconds` of 16-bit samples.
const pcm = (seconds, seed) => {
  const b = Buffer.alloc(Math.round(seconds * RATE) * 2);
  let r = seed;
  for (let i = 0; i < b.length / 2; i += 1) {
    r = (r * 1103515245 + 12345) % 2147483648;
    const part = Math.floor(i / RATE) % 4;
    const v = [
      9000 * Math.sin(i / (5 + seed)) + (r % 200),
      (r % 65536) - 32768,
      0,
      i % 40 < 20 ? 32767 : -32768,
    ][part];
    b.writeInt16LE(Math.round(v), i * 2);
  }
  return b;
};

const decode = (file) => {
  const data = new Uint8Array(fs.readFileSync(file));
  const out = [];
  let at = 0;
  const dec = Flac.create_libflac_decoder(true);
  Flac.init_decoder_stream(
    dec,
    (n) => {
      const buffer = data.subarray(at, at + n);
      at += buffer.length;
      return { buffer, readDataLength: buffer.length, error: false };
    },
    (channels) => out.push(Buffer.from(channels[0])),
    (code, msg) => assert.fail(`decoder: ${msg}`),
  );
  assert.ok(Flac.FLAC__stream_decoder_process_until_end_of_stream(dec));
  assert.ok(Flac.FLAC__stream_decoder_finish(dec), 'the MD5 in the file is that of the samples');
  Flac.FLAC__stream_decoder_delete(dec);
  return Buffer.concat(out);
};

describe('Hugging Face audio', () => {
  let dir;
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vf-flac-'));
  });
  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const segment = (name, body) =>
    fs.writeFileSync(path.join(dir, name), Buffer.concat([header(body.length / 2, RATE), body]));

  it('holds every recorded sample, segments in order, pre-roll first', async () => {
    const parts = [pcm(1.3, 3), pcm(25.01, 1), pcm(4, 2)];
    segment('audio-pre.wav', parts[0]);
    segment('audio-000.wav', parts[1]);
    segment('audio-001.wav', parts[2]);
    const all = Buffer.concat(parts);
    const out = path.join(dir, 'x.flac');
    const seconds = await sessionToFlac(dir, out);
    assert.equal(seconds, all.length / 2 / RATE);
    assert.equal(flacSeconds(out), seconds);
    const file = fs.readFileSync(out);
    assert.equal(file.toString('latin1', 0, 4), 'fLaC');
    assert.deepEqual(file.subarray(26, 42), crypto.createHash('md5').update(all).digest());
    assert.ok(decode(out).equals(all));
    assert.equal(fs.existsSync(`${out}.part`), false);
  });

  it('the laptop’s own microphone goes in a file of its own', async () => {
    const [line, a, b] = [pcm(2, 3), pcm(1.5, 1), pcm(1, 2)];
    segment('audio-000.wav', line);
    segment('mic-000.wav', a);
    segment('mic-001.wav', b);
    const out = path.join(dir, 'mic.flac');
    assert.equal(await sessionToFlac(dir, out, 'mic'), 2.5);
    assert.ok(decode(out).equals(Buffer.concat([a, b])));
    assert.equal(await sessionToFlac(dir, path.join(dir, 'x.flac')), 2);
  });

  it('a session with no audio gives a length of 0', async () => {
    assert.equal(await sessionToFlac(dir, path.join(dir, 'x.flac')), 0);
  });
});
