// node replay.js <line.f32> <mic.f32|-> <out.f32|->: 16 kHz mono float32 audio through the app's own
// input/core.js, as the audio worklet runs it. Prints when it changed source and the gain it used.
const fs = require('fs');
const { createCore, PARAMS } = require('../../www/main/addons/voice-follow/input/core');

const read = (f) => {
  const b = fs.readFileSync(f);
  return new Float32Array(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength));
};
const [, , lineFile, micFile, outFile] = process.argv;
const line = read(lineFile);
const mic = micFile === '-' ? null : read(micFile);
const core = createCore(16000, PARAMS);
const N = 128;
const out = new Float32Array(line.length);
const switches = [];
const gain = [];
let source = 'line';
let micSamples = 0;
for (let i = 0; i + N <= line.length; i += N) {
  const block = out.subarray(i, i + N);
  core.process([line.subarray(i, i + N)], mic && [mic.subarray(i, i + N)], block, N);
  const s = core.state();
  if (s.source !== source) {
    source = s.source;
    switches.push([Math.round(i / 1600) / 10, source]);
  }
  if (source === 'mic') micSamples += N;
  if (i % 160000 < N) gain.push(Math.round(s.gainDb * 10) / 10);
}
if (outFile !== '-') fs.writeFileSync(outFile, Buffer.from(out.buffer));
console.log(
  JSON.stringify({
    onMicPct: Math.round((100 * micSamples) / line.length),
    switches,
    peak: out.reduce((a, v) => Math.max(a, Math.abs(v)), 0),
    gain,
  }),
);
