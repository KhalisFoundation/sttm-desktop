// Which finished sessions the Hugging Face step takes: every recording, never a usage log. And
// that it never gets in the way: long recordings, a program that is on, and failures.
// Run with: node --test www/main/addons/voice-follow/shadow/hf.test.js
const { describe, it, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const hf = require('./hf');
const bus = require('./bus');

const { ready } = hf;

describe('Hugging Face step: which sessions are ready', () => {
  let root;
  const session = (id, sessionJson, files = ['score.json']) => {
    const dir = path.join(root, id);
    fs.mkdirSync(dir, { recursive: true });
    if (sessionJson !== undefined) fs.writeFileSync(path.join(dir, 'session.json'), sessionJson);
    files.forEach((f) => fs.writeFileSync(path.join(dir, f), '{}'));
    return dir;
  };
  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'vf-hf-'));
  });
  afterEach(() => {
    fs.rmSync(root, { recursive: true, force: true });
  });

  it('a recording from before the usage log existed (no audio mark) is pushed', () => {
    assert.equal(ready(session('a', JSON.stringify({ id: 'a' }))), true);
  });
  it('a recording marked audio: true is pushed', () => {
    assert.equal(ready(session('b', JSON.stringify({ id: 'b', audio: true }))), true);
  });
  it('a recording whose session.json is missing or unreadable is still pushed', () => {
    assert.equal(ready(session('c')), true);
    assert.equal(ready(session('d', '{not json')), true);
  });
  it('a usage log (audio: false) is never pushed, so it cannot hold back recordings', () => {
    assert.equal(ready(session('e', JSON.stringify({ id: 'e', audio: false }))), false);
  });
  it('a session still running (no score.json) or already pushed is not ready', () => {
    assert.equal(ready(session('f', JSON.stringify({ id: 'f' }), [])), false);
    assert.equal(
      ready(session('g', JSON.stringify({ id: 'g' }), ['score.json', 'hf-pushed.json'])),
      false,
    );
  });
});

describe('Hugging Face step: never in the way', () => {
  let root;
  let token;
  let clock;
  let pushed;
  let result;
  const push = async (dir) => {
    pushed.push(path.basename(dir));
    if (result[path.basename(dir)]) throw new Error(result[path.basename(dir)]);
    fs.writeFileSync(path.join(dir, 'hf-pushed.json'), '{}');
    return 'repo';
  };
  const drain = () => hf.drain({ push, now: () => clock });
  // A recording with this much sound; the file is sparse, so a long one takes no disk space.
  const recording = (id, bytes, file = 'audio-000.wav') => {
    const dir = path.join(root, id);
    fs.mkdirSync(path.join(dir, 'hf'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'session.json'), '{"audio":true}');
    fs.writeFileSync(path.join(dir, 'score.json'), '{}');
    fs.writeFileSync(path.join(dir, 'hf', 'x.parquet'), 'half built');
    if (bytes) {
      fs.writeFileSync(path.join(dir, file), '');
      fs.truncateSync(path.join(dir, file), bytes);
    }
    return dir;
  };
  const skipped = (dir) =>
    fs.existsSync(path.join(dir, 'hf-skipped.json'))
      ? JSON.parse(fs.readFileSync(path.join(dir, 'hf-skipped.json'), 'utf8')).reason
      : null;
  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'vf-hf-'));
    token = '';
    clock = 1e9;
    pushed = [];
    result = {};
    hf.start(
      root,
      () => token,
      () => {},
    ); // no key yet, so nothing runs until drain() below
    token = 'test';
  });
  afterEach(() => {
    bus.end();
    hf.stop();
    fs.rmSync(root, { recursive: true, force: true });
  });

  it('a long recording is left to Azure, its sound untouched, and does not hold back the next', async () => {
    const long = recording('a', hf.MAX_AUDIO_BYTES + 1);
    recording('b', 1000);
    await drain();
    assert.deepEqual(pushed, ['b']);
    assert.equal(skipped(long), 'too long');
    assert.equal(fs.statSync(path.join(long, 'audio-000.wav')).size, hf.MAX_AUDIO_BYTES + 1);
    assert.equal(fs.existsSync(path.join(long, 'hf')), false);
    await drain();
    assert.deepEqual(pushed, ['b']);
  });
  it('a recording at the limit is pushed; an older WebM one counts by its length', async () => {
    recording('a', hf.MAX_AUDIO_BYTES);
    const webm = recording('b', hf.MAX_AUDIO_BYTES / 8 + 1, 'audio-000.webm');
    await drain();
    assert.deepEqual(pushed, ['a']);
    assert.equal(skipped(webm), 'too long');
  });
  it('a recording with no sound in it is tried once at most', async () => {
    const none = recording('a', 0);
    const silent = recording('b', 44);
    recording('c', 1000);
    result.b = 'no audio to push';
    await drain();
    await drain();
    assert.deepEqual(pushed, ['b', 'c']);
    assert.equal(skipped(none), 'no audio');
    assert.equal(skipped(silent), 'no audio');
  });
  it('nothing is pushed while a program is on', async () => {
    recording('a', 1000);
    const live = path.join(root, 'live');
    fs.mkdirSync(live);
    bus.begin(live, Date.now());
    await drain();
    assert.deepEqual(pushed, []);
    bus.end();
    fs.rmSync(live, { recursive: true });
    await drain();
    assert.deepEqual(pushed, ['a']);
  });
  it('after a failure it waits longer each time, up to an hour, and another goes first', async () => {
    recording('a', 1000);
    recording('b', 1000);
    result.a = 'Failed to fetch';
    result.b = 'Failed to fetch';
    for (let min = 0; min < 24 * 60; min += 2) {
      // eslint-disable-next-line no-await-in-loop
      await drain();
      clock += 2 * 60 * 1000;
    }
    assert.deepEqual(pushed.slice(0, 4), ['a', 'b', 'a', 'b']);
    assert.ok(pushed.length < 30, `${pushed.length} tries in a day`);
    result = {};
    clock += 60 * 60 * 1000;
    await drain();
    assert.ok(fs.existsSync(path.join(root, 'a', 'hf-pushed.json')));
    assert.ok(fs.existsSync(path.join(root, 'b', 'hf-pushed.json')));
  });
});
