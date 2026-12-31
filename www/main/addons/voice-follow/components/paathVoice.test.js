const test = require('node:test');
const assert = require('node:assert');
const { createPaathVoice } = require('./paathVoice');

// s = sung with tabla, m = the same sound without tabla, r = read, . = a pause; 2 s each
const WINDOW = {
  s: { sung: true, voice: true, tabla: 0.2 },
  m: { sung: true, voice: true, tabla: 0.02 },
  r: { sung: false, voice: true, tabla: 0 },
};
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

test('sangat reading together in a melody, without tabla, is reading', () => {
  assert.equal(after('m'.repeat(60)), false);
  assert.equal(after('mmmmmmmmsmmmmmmmmmmmmmmsmmmmmmmm'), false, 'a beat now and then');
});

test('kirtan stays kirtan while the tabla rests', () => {
  const v = createPaathVoice();
  play(v, 's'.repeat(20));
  assert.ok(play(v, 'm'.repeat(20), 40000).every(Boolean));
  assert.equal(play(v, 'm'.repeat(30), 80000).pop(), false, 'over a minute without it');
});

test('a Bani read in a melody after kirtan is not held as kirtan by the tabla before it', () => {
  const v = createPaathVoice();
  play(v, 's'.repeat(30));
  v.opened();
  const r = play(v, 'm'.repeat(12), 60000);
  assert.ok(r.slice(7).every((x) => x === false));
});

test('a window without a tabla score counts as no tabla', () => {
  const v = createPaathVoice();
  for (let i = 0; i < 20; i += 1)
    assert.equal(v.hear({ t: i * 2000, sung: true, voice: true }), false);
});
