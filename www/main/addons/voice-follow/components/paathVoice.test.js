const test = require('node:test');
const assert = require('node:assert');
const { createPaathVoice } = require('./paathVoice');

// s = a sung window, r = a read one, . = a pause; 2 s each
const WINDOW = { s: { sung: true, voice: true }, r: { sung: false, voice: true } };
const play = (v, sound, from = 0) =>
  Array.from(sound).map((c, i) =>
    v.hear({ t: from + i * 2000, ...(WINDOW[c] || { sung: false, voice: false }) }),
  );
const after = (sound) => play(createPaathVoice(), sound).pop();

test('read until it is known to be sung', () => {
  assert.equal(after('s'), false);
  assert.equal(after('sssssss'), false);
  assert.equal(after('ssssssss'), true, 'about 16 s of singing');
  assert.equal(after('rrrrrrrrrrrr'), false);
});

test('a reader who sounds sung now and then is still reading', () => {
  assert.equal(after('rsrsrrssrsrsrssrrs'), false);
  assert.equal(after('ssssssrrssssssrr'), false);
});

test('sung stays sung through a few read-sounding windows, and ends when it is read', () => {
  const v = createPaathVoice();
  play(v, 'ssssssss');
  assert.ok(play(v, 'srrssrrs', 16000).every(Boolean));
  assert.equal(play(v, 'rrrrrrrr', 32000).pop(), false);
});

test('a pause changes nothing', () => {
  const v = createPaathVoice();
  play(v, 'ssssssss');
  assert.ok(play(v, '..........', 16000).every(Boolean));
  assert.equal(after('ssss....ssss'), true);
});

test('Autopilot stopped and started again: as read', () => {
  const v = createPaathVoice();
  play(v, 'ssssssss');
  assert.equal(play(v, 's', 14000 + 61000).pop(), false);
});

test('a Bani opened after kirtan is judged by its own sound', () => {
  const v = createPaathVoice();
  play(v, 'ssssssss');
  v.opened();
  // read like a chant: neither clearly sung nor clearly read
  const r = play(v, 'srsrsrsrsrsr', 16000);
  assert.equal(r[6], true, 'not known yet');
  assert.ok(r.slice(7).every((x) => x === false));
});

test('a Bani opened while it is being sung stays sung', () => {
  const v = createPaathVoice();
  play(v, 'ssssssss');
  v.opened();
  assert.ok(play(v, 'ssssrssssrrsss', 16000).every(Boolean));
});
