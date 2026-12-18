/* eslint-disable no-restricted-syntax, no-continue */ // a line-for-line port of the iPhone app's Swift: its loops are kept as they are so the two can be checked side by side
// Replays saved model output through the v6 tracker and prints the display timeline as JSON, the
// same file format as the iPhone app's Swift replay (scripts/tracker_replay, WINDOWS=1 RESCORE=1),
// so the two can be compared change for change.
//
//   node replay.js <tracker dir> <capture.win.bin> <capture.win.bin.heads.bin>
//
// The capture comes from sidak-ios scripts/tracker_replay/capture.py --windows --heads.
const fs = require('fs');
const { loadTracker } = require('./tracker');
const { RIGHT_CONTEXT } = require('./ctc-tracker');

const VOCAB = 513;
const HEAD = 47;

function* records(buf) {
  let o = 0;
  while (o < buf.length) {
    const first = buf.readInt32LE(o);
    const frames = buf.readInt32LE(o + 4);
    const textBytes = buf.readInt32LE(o + 8);
    o += 12;
    const values = new Float32Array(
      buf.buffer.slice(buf.byteOffset + o, buf.byteOffset + o + frames * VOCAB * 4),
    );
    o += frames * VOCAB * 4;
    const text = buf.toString('utf8', o, o + textBytes);
    o += textBytes;
    yield { first, frames, values, text };
  }
}

function* headRecords(buf) {
  let o = 0;
  while (o < buf.length) {
    const first = buf.readInt32LE(o);
    const n = buf.readInt32LE(o + 4);
    o += 8;
    const all = new Float32Array(
      buf.buffer.slice(buf.byteOffset + o, buf.byteOffset + o + 2 * n * HEAD * 4),
    );
    o += 2 * n * HEAD * 4;
    yield { first, n, base: all.subarray(0, n * HEAD), first47: all.subarray(n * HEAD) };
  }
}

function main() {
  const [dir, capture, headsFile] = process.argv.slice(2);
  const { tracker } = loadTracker(dir);
  const heads = headRecords(fs.readFileSync(headsFile));
  const changes = [];
  let hops = 0;
  let time = 0;
  const t0 = Date.now();
  for (const r of records(fs.readFileSync(capture))) {
    const h = heads.next().value;
    if (!h || h.first !== r.first || h.n !== r.frames)
      throw new Error(`heads do not match window ${hops}`);
    const upto = r.first + r.frames - RIGHT_CONTEXT;
    time = (upto + RIGHT_CONTEXT) / 12.5;
    const card = tracker.hop(
      r.values,
      { base: h.base, first: h.first47 },
      r.first,
      r.frames,
      VOCAB,
      upto,
      r.text,
    );
    if (card != null) changes.push({ time, display: card });
    hops += 1;
  }
  process.stderr.write(`${hops} hops in ${((Date.now() - t0) / 1000).toFixed(2)} s\n`);
  process.stdout.write(JSON.stringify({ hops, lastHopSeconds: time, changes }));
}

main();
