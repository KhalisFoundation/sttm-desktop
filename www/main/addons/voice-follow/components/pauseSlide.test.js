const test = require('node:test');
const assert = require('node:assert');
const { voiceHeard, pausePick, pauseOver, otherSung, PAUSE_NEVER } = require('./pauseSlide');

const windows = (...v) => v.map((x, i) => ({ t: i * 2000, v: x }));

test('instruments alone are not a voice; singing under loud instruments is', () => {
  assert.strictEqual(voiceHeard(windows(0.003, 0.002, 0.006, 0.003), 7000), false);
  assert.strictEqual(voiceHeard(windows(0.003, 0.9, 0.002, 0.002), 7000), false); // one loud moment
  assert.strictEqual(voiceHeard(windows(0.02, 0.06, 0.03, 0.05), 7000), true);
  assert.strictEqual(voiceHeard(windows(0.6, 0.8, 0.9, 0.7), 7000), true);
});

test('only the last windows count', () => {
  assert.strictEqual(voiceHeard(windows(0.9, 0.9, 0.9, 0.003, 0.002, 0.004, 0.003), 13000), false);
  assert.strictEqual(voiceHeard(windows(0.002, 0.003, 0.002, 0.5, 0.6, 0.5, 0.4), 13000), true);
});

test('too few or old windows: unknown, so the slide works as before', () => {
  assert.strictEqual(voiceHeard([], 7000), true);
  assert.strictEqual(voiceHeard(windows(0.002, 0.002, 0.002), 7000), true);
  assert.strictEqual(voiceHeard(windows(0.002, 0.002, 0.002, 0.002), 60000), true);
});

test('the setting: as decided, after a while, or never', () => {
  [undefined, null, 'x', 7, true].forEach((v) => assert.strictEqual(pausePick(v), 0));
  assert.strictEqual(pauseOver(0, 1000, 1000), true);
  assert.strictEqual(pauseOver(30, 1000, 30000), false);
  assert.strictEqual(pauseOver(30, 1000, 31000), true);
  assert.strictEqual(pauseOver(PAUSE_NEVER, 0, 1e9), false);
});

test('another Shabad sung over a kept pangti', () => {
  assert.strictEqual(otherSung(2, 0, 9000), false); // a short check
  assert.strictEqual(otherSung(1, 0, 60000), false);
  assert.strictEqual(otherSung(2, 0, 10000), true);
});
