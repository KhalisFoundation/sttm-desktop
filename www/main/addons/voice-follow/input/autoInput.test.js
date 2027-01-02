const test = require('node:test');
const assert = require('node:assert');
const { createCore, PARAMS } = require('./core');
const { standbyFor } = require('./autoInput');

const RATE = 16000;
const N = 128;
const level = (db) => 10 ** (db / 20);
const tone =
  (amp, hz = 440) =>
  (i) =>
    amp * Math.sin((2 * Math.PI * hz * i) / RATE);
const cut = (f) => (i) => Math.max(-1, Math.min(1, f(i)));
const mic = tone(0.1, 300);
const silent = () => 0;

// Plays seconds of (line, mic) through a core; returns the output and each second's state.
const play = (core, seconds, line, micFn, from = 0) => {
  const out = [];
  const states = [];
  for (let i = from; i < from + seconds * RATE; i += N) {
    const a = Float32Array.from({ length: N }, (_, k) => line(i + k));
    const b = micFn && Float32Array.from({ length: N }, (_, k) => micFn(i + k));
    const o = new Float32Array(N);
    core.process([a], b && [b], o, N);
    out.push(...o);
    if (Math.floor(i / RATE) !== Math.floor((i - N) / RATE)) states.push(core.state());
  }
  return { out, states, end: core.state() };
};
const peak = (x) => x.reduce((a, v) => Math.max(a, Math.abs(v)), 0);
const rmsDb = (x) => 10 * Math.log10(x.reduce((a, v) => a + v * v, 0) / x.length);

test('a hot line-in goes to the microphone after 5 s, and back after 15 clean seconds', () => {
  const core = createCore(RATE, PARAMS);
  assert.strictEqual(play(core, 4, cut(tone(2)), mic).end.source, 'line');
  assert.strictEqual(play(core, 2, cut(tone(2)), mic).end.source, 'mic');
  assert.strictEqual(play(core, 12, tone(0.3), mic).end.source, 'mic');
  assert.strictEqual(play(core, 5, tone(0.3), mic).end.source, 'line');
});

test('a line-in still cut off a third of the time keeps the microphone', () => {
  const core = createCore(RATE, PARAMS);
  play(core, 7, cut(tone(2)), mic);
  const some = (i) => (i % (3 * RATE) < RATE ? cut(tone(2))(i) : tone(0.3)(i));
  assert.ok(play(core, 60, some, mic).states.every((s) => s.source === 'mic'));
});

test('one loud moment changes nothing', () => {
  const core = createCore(RATE, PARAMS);
  play(core, 10, tone(0.3), mic);
  play(core, 2, cut(tone(2)), mic);
  assert.strictEqual(play(core, 10, tone(0.3), mic).end.source, 'line');
});

test('a hot line-in stays when there is no microphone, or it hears nothing', () => {
  assert.strictEqual(play(createCore(RATE, PARAMS), 10, cut(tone(2)), null).end.source, 'line');
  assert.strictEqual(play(createCore(RATE, PARAMS), 10, cut(tone(2)), silent).end.source, 'line');
});

test('a silent line-in goes to the microphone after 15 s, and back after 15 s of sound', () => {
  const core = createCore(RATE, PARAMS);
  const dead = tone(level(-100)); // a dead cable's own noise
  play(core, 10, tone(0.3), mic);
  assert.strictEqual(play(core, 14, dead, mic).end.source, 'line');
  const { end } = play(core, 2, dead, mic);
  assert.deepStrictEqual([end.source, end.why], ['mic', 'silent']);
  assert.ok(play(core, 120, dead, mic).states.every((s) => s.source === 'mic'));
  assert.strictEqual(play(core, 14, tone(0.3), mic).end.source, 'mic');
  const back = play(core, 2, tone(0.3), mic).end;
  assert.deepStrictEqual([back.source, back.why], ['line', null]);
});

test('a click or a pause is not the line-in coming back or going', () => {
  const core = createCore(RATE, PARAMS);
  const pause = tone(level(-60) * Math.SQRT2);
  assert.strictEqual(play(core, 90, pause, mic).end.source, 'line');
  play(core, 32, silent, mic);
  const click = (i) => (i % (4 * RATE) < RATE ? tone(0.3)(i) : 0);
  assert.ok(play(core, 40, click, mic).states.every((s) => s.source === 'mic'));
});

test('a silent line-in stays when the microphone hears nothing either, or the sevadaar says so', () => {
  assert.strictEqual(play(createCore(RATE, PARAMS), 60, silent, silent).end.source, 'line');
  const core = createCore(RATE, PARAMS);
  core.stayOnLine(true);
  assert.strictEqual(play(core, 60, silent, mic).end.source, 'line');
});

test('a hot line-in that goes silent is not gone back to; one that comes back hot neither', () => {
  const core = createCore(RATE, PARAMS);
  assert.strictEqual(play(core, 7, cut(tone(2)), mic).end.why, 'hot');
  assert.ok(play(core, 60, silent, mic).states.every((s) => s.source === 'mic'));
  assert.ok(play(core, 30, cut(tone(2)), mic).states.every((s) => s.source === 'mic'));
  assert.strictEqual(play(core, 16, tone(0.3), mic).end.source, 'line');
});

test('the sevadaar keeps the line-in', () => {
  const core = createCore(RATE, PARAMS);
  assert.strictEqual(play(core, 7, cut(tone(2)), mic).end.source, 'mic');
  core.stayOnLine(true);
  assert.strictEqual(play(core, 20, cut(tone(2)), mic).end.source, 'line');
  core.stayOnLine(false);
  assert.strictEqual(play(core, 2, cut(tone(2)), mic).end.source, 'mic');
});

test('one side cut off is heard as too hot, though the mix is not', () => {
  const core = createCore(RATE, PARAMS);
  const o = new Float32Array(N);
  for (let i = 0; i < 7 * RATE; i += N) {
    const l = Float32Array.from({ length: N }, (_, k) => cut(tone(2))(i + k));
    const m = Float32Array.from({ length: N }, (_, k) => mic(i + k));
    core.process([l, new Float32Array(N)], [m], o, N);
  }
  assert.strictEqual(core.state().source, 'mic');
});

test('a quiet input is raised to about -20 dB; a normal or loud one is left alone', () => {
  const quiet = play(createCore(RATE, PARAMS), 40, tone(level(-45) * Math.SQRT2), null);
  assert.ok(Math.abs(rmsDb(quiet.out.slice(-RATE)) + 20) < 1.5, `${rmsDb(quiet.out.slice(-RATE))}`);
  const normal = tone(level(-15) * Math.SQRT2);
  const same = play(createCore(RATE, PARAMS), 10, normal, null);
  assert.strictEqual(same.end.gainDb, 0);
  assert.ok(Math.abs(same.out[RATE + N] - normal(RATE)) < 1e-6); // one block later, untouched
});

test('raising never clips, even when a shout follows soft paath', () => {
  const core = createCore(RATE, PARAMS);
  assert.ok(play(core, 40, tone(0.005), null).end.gainDb > 20);
  const ceiling = level(PARAMS.CEILING_DB) + 1e-3;
  assert.ok(peak(play(core, 3, tone(0.5), null, 40 * RATE).out) <= ceiling);
  assert.ok(peak(play(core, 3, tone(0.02), null, 43 * RATE).out) <= ceiling);
});

test('the gain holds in a pause', () => {
  const core = createCore(RATE, PARAMS);
  const before = play(core, 30, tone(level(-35) * Math.SQRT2), null).end.gainDb;
  const after = play(core, 30, tone(level(-62) * Math.SQRT2), null, 30 * RATE).end.gainDb;
  assert.ok(Math.abs(after - before) < 0.2, `${before} ${after}`);
});

test('no sudden jump when the source changes', () => {
  const { out } = play(createCore(RATE, PARAMS), 8, cut(tone(2, 100)), mic);
  let step = 0;
  for (let i = 1; i < out.length; i += 1) step = Math.max(step, Math.abs(out[i] - out[i - 1]));
  assert.ok(step < 0.12, `${step}`);
});

test('createCore needs nothing from outside itself (the worklet gets only its text)', () => {
  // eslint-disable-next-line no-new-func
  const alone = new Function(`"use strict"; return (${createCore.toString()});`)();
  assert.strictEqual(play(alone(RATE, PARAMS), 7, cut(tone(2)), mic).end.source, 'mic');
});

test('the microphone to turn to: the laptop’s own, and only for a cable', () => {
  const list = [
    'Default - Line (CUBILUX HLMS-C4) (0bda:4dc7)',
    'Line (CUBILUX HLMS-C4) (0bda:4dc7)',
    'Microphone (Realtek CE USB Audio) (0bda:4add)',
    'Iriun Webcam #4',
    'Microphone Array (Intel® Smart Sound Technology for Digital Microphones)',
  ].map((label, i) => ({ kind: 'audioinput', deviceId: i ? `d${i}` : 'default', label }));
  const pick = (label) => (standbyFor(label, list) || {}).deviceId;
  assert.strictEqual(pick(list[0].label), 'd4');
  assert.strictEqual(pick('Line (CUBILUX LINE IN ADAPTER LC6) (0bda:4dcf)'), 'd4');
  assert.strictEqual(pick(list[2].label), 'd4');
  assert.strictEqual(pick(list[4].label), undefined);
  assert.strictEqual(pick('Phone (scan a code)'), undefined);
  assert.strictEqual(pick('Iriun Webcam #4'), undefined);
  assert.strictEqual(standbyFor(list[1].label, list.slice(0, 4)), null);
  const mac = [{ kind: 'audioinput', deviceId: 'm', label: 'MacBook Pro Microphone (Built-in)' }];
  assert.strictEqual(standbyFor('Scarlett 2i2 USB', mac).deviceId, 'm');
});
