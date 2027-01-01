// node --test www/main/addons/voice-follow/engine/stream.test.js
// The running output with a stand-in model: row r of a piece says which row of the audio it is.
const { describe, it } = require('node:test');
const assert = require('node:assert');
const { StreamHearing, melFrame, ROW } = require('./stream');
const { gradeStream } = require('./hwcheck');

const SR = 16000;
const audio = (seconds) =>
  Float32Array.from({ length: seconds * SR }, (_, i) => Math.sin(i * 0.07) * Math.sin(i * 0.0003));

// The state counts finished pieces, so each output row can carry its own row number.
function standIn() {
  const calls = { full: 0, early: 0 };
  const run = async (x, state, early) => {
    calls[early ? 'early' : 'full'] += 1;
    const piece = state || 0;
    const rows = new Float32Array(16 * 2);
    for (let r = 0; r < 16; r += 1) {
      rows[r * 2] = piece * 16 + r;
      rows[r * 2 + 1] = early ? 1 : 0;
    }
    return { rows, classes: 2, state: early ? null : piece + 1 };
  };
  const hearing = new StreamHearing({ run, chunkFrames: 64, inputFrames: 77, holdRows: 3 });
  return { hearing, calls };
}
const feed = (hearing, pcm, step = 2048) => {
  for (let p = 0; p < pcm.length; p += step) {
    const chunk = pcm.slice(p, p + step);
    hearing.hear(chunk, chunk);
    hearing.hear(chunk, chunk); // the second engine hands over the same chunk
  }
};
const rowNumbers = (out) => Array.from({ length: out.frames }, (_, r) => out.data[r * out.C]);

describe('StreamHearing', () => {
  it('answers a window with its own rows, in order, up to about 0.15 s ago', async () => {
    const { hearing } = standIn();
    const pcm = audio(20);
    feed(hearing, pcm);
    assert.equal(hearing.total, pcm.length); // each chunk heard once
    const out = await hearing.window(pcm.slice(pcm.length - 4 * SR));
    const rows = rowNumbers(out);
    assert.equal(rows[0], (16 * SR) / ROW);
    rows.forEach((r, i) => assert.equal(r, rows[0] + i));
    const behindS = 20 - ((rows[rows.length - 1] + 1) * ROW) / SR;
    assert.ok(behindS >= 0 && behindS < 0.25, `${behindS}`);
  });

  it('hears every second once, whatever window is asked for; one early look per moment', async () => {
    const { hearing, calls } = standIn();
    const pcm = audio(30);
    for (let p = 0; p + 4096 <= pcm.length; p += 4096) {
      const chunk = pcm.slice(p, p + 4096);
      hearing.hear(chunk, chunk);
      const end = p + 4096;
      // eslint-disable-next-line no-await-in-loop
      await Promise.all(
        [4, 10].map((s) => hearing.window(pcm.slice(Math.max(0, end - s * SR), end))),
      );
    }
    assert.ok(Math.abs(calls.full - 30 / 0.64) <= 1, `${calls.full}`);
    assert.ok(calls.early <= Math.ceil(pcm.length / 4096), `${calls.early}`);
  });

  it('a window asked for late still ends where its own audio ended', async () => {
    const { hearing } = standIn();
    const pcm = audio(12);
    feed(hearing, pcm.slice(0, 2048 * 80));
    const older = pcm.slice(2048 * 80 - 4 * SR, 2048 * 80);
    feed(hearing, pcm.slice(2048 * 80));
    const rows = rowNumbers(await hearing.window(older));
    assert.ok((rows[rows.length - 1] + 1) * ROW <= 2048 * 80);
  });

  it('a new session starts from silence, also for a window still waiting', async () => {
    const { hearing, calls } = standIn();
    const pcm = audio(8);
    feed(hearing, pcm);
    const waiting = hearing.window(pcm.slice(4 * SR));
    hearing.reset();
    assert.equal((await waiting).frames, 1);
    assert.equal(calls.full, 0);
    feed(hearing, pcm);
    assert.equal(rowNumbers(await hearing.window(pcm.slice(0)))[0], 0);
  });

  it('a long stretch handed over at once (a computer far behind) is heard to its end', async () => {
    const pcm = audio(40);
    const [whole, pieces] = [standIn().hearing, standIn().hearing];
    whole.hear(pcm, pcm);
    whole.hear(pcm, pcm); // the second engine hands over the same one
    feed(pieces, pcm);
    assert.equal(whole.total, pcm.length);
    assert.equal(whole.frameCount, pieces.frameCount);
    const last = whole.frameCount - 1;
    assert.deepEqual(whole.frames.get(last), pieces.frames.get(last));
  });

  it('keeps going for hours without keeping the audio', async () => {
    const { hearing } = standIn();
    const pcm = audio(4);
    for (let k = 0; k < 60; k += 1) {
      feed(hearing, pcm);
      // eslint-disable-next-line no-await-in-loop
      await hearing.window(pcm);
    }
    assert.ok(hearing.rows.size <= 24);
    assert.ok(hearing.frames.size < 200);
    assert.equal(hearing.audio.length, SR * 28);
  });
});

describe('melFrame', () => {
  it('a pure tone peaks in its own band', () => {
    const f = melFrame((i) => Math.sin((2 * Math.PI * 1000 * i) / SR));
    const at = f.indexOf(Math.max(...f));
    const mel = (hz) => 1127 * Math.log(1 + hz / 700);
    const want = Math.round(((mel(1000) - mel(20)) / (mel(7600) - mel(20))) * 81 - 1);
    assert.ok(Math.abs(at - want) <= 1, `${at} ${want}`);
  });
});

describe('gradeStream', () => {
  it('counts pieces, not windows', () => {
    const g = gradeStream({ pieceMs: 25, passesPerS: 5.5625, ramGb: 8 });
    assert.equal(g.verdict, 'great');
    assert.equal(g.load, 0.14);
    assert.equal(gradeStream({ pieceMs: 300, passesPerS: 5.5625, ramGb: 8 }).verdict, 'below');
  });
});
