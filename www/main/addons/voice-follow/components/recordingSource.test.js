const test = require('node:test');
const assert = require('node:assert');
const rec = require('./recordingSource');

test('audio and video files are playable, others are not', () => {
  ['kirtan.mp3', 'Diwan.MP4', 'a.wav', 'b.m4a', 'c.webm', 'd.mov', 'e.flac'].forEach((n) =>
    assert.ok(rec.playable(n), n),
  );
  ['notes.txt', 'slides.pptx', 'photo.jpg', '', undefined].forEach((n) =>
    assert.ok(!rec.playable(n), String(n)),
  );
});

test('a recording is the source only between arm and close', () => {
  assert.strictEqual(rec.active(), false);
  rec.arm({ name: 'kirtan.mp3' });
  assert.strictEqual(rec.active(), true);
  assert.strictEqual(rec.name(), 'kirtan.mp3');
  assert.deepStrictEqual(rec.progress(), { at: 0, length: 0 });
  rec.close();
  assert.strictEqual(rec.active(), false);
  assert.strictEqual(rec.name(), '');
});

test('asking for the stream with no recording open is refused', async () => {
  await assert.rejects(() => rec.stream(), /No recording/);
});
