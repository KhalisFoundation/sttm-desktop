// Local audio goes once Azure has the whole session, and never before.
// Run with: node --test www/main/addons/voice-follow/shadow/storage.test.js
const { describe, it, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const { sweep } = require('./storage');

describe('shadow storage', () => {
  let root;
  const FILES = ['session.json', 'score.json', 'audio-pre.wav', 'audio-000.wav', 'audio-001.webm'];
  // `sent`: the files Azure has, with the size it has them at.
  const session = (id, sent) => {
    const dir = path.join(root, id);
    fs.mkdirSync(path.join(dir, 'hf'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'hf', 'x.parquet'), 'an older version built this');
    FILES.forEach((f) => fs.writeFileSync(path.join(dir, f), 'data'));
    fs.writeFileSync(path.join(dir, 'uploaded.json'), JSON.stringify(sent));
    return dir;
  };
  const all = Object.fromEntries(FILES.map((f) => [f, 4]));
  const audio = (dir) =>
    fs.readdirSync(dir).filter((f) => f.startsWith('audio-') && !f.endsWith('.json'));
  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'vf-store-'));
  });
  afterEach(() => {
    fs.rmSync(root, { recursive: true, force: true });
  });

  it('a session all on Azure: the audio goes, the small logs stay', () => {
    const dir = session('a', all);
    sweep(root, null);
    assert.deepEqual(audio(dir), []);
    assert.ok(fs.existsSync(path.join(dir, 'session.json')));
    assert.ok(fs.existsSync(path.join(dir, 'audio-removed.json')));
  });
  it('one file missing on Azure, or there at another size: no audio is touched', () => {
    const { 'audio-001.webm': _, ...missing } = all;
    const a = session('a', missing);
    const b = session('b', { ...all, 'audio-000.wav': 3 });
    const c = session('c', {});
    sweep(root, null);
    [a, b, c].forEach((d) => assert.equal(audio(d).length, 3));
  });
  it('a usage log (no audio) and a session folder only just made are left as they are', () => {
    const log = path.join(root, 'log');
    const fresh = path.join(root, 'new');
    [log, fresh].forEach((d) => fs.mkdirSync(d));
    fs.writeFileSync(path.join(log, 'session.json'), 'data');
    fs.writeFileSync(path.join(log, 'uploaded.json'), '{"session.json":4}');
    sweep(root, null);
    assert.deepEqual(fs.readdirSync(log).sort(), ['session.json', 'uploaded.json']);
    assert.deepEqual(fs.readdirSync(fresh), []);
  });
  it('the copy an older version built for Hugging Face goes, on Azure or not', () => {
    const a = session('a', all);
    const b = session('b', {});
    sweep(root, null);
    [a, b].forEach((d) => assert.equal(fs.existsSync(path.join(d, 'hf')), false));
  });
  it('with a Hugging Face key, the audio waits until Hugging Face has it too', () => {
    const waits = session('a', all);
    const pushed = session('b', all);
    fs.writeFileSync(path.join(pushed, 'hf-pushed.json'), '{}');
    fs.writeFileSync(
      path.join(pushed, 'uploaded.json'),
      JSON.stringify({ ...all, 'hf-pushed.json': 2 }),
    );
    sweep(root, null, () => {}, true);
    assert.equal(audio(waits).length, 3);
    assert.ok(fs.existsSync(path.join(waits, 'hf')));
    assert.deepEqual(audio(pushed), []);
    assert.equal(fs.existsSync(path.join(pushed, 'hf')), false);
  });
  it('a folder another program holds open does not hold back the others, and is tried again', () => {
    const a = session('a', all);
    const b = session('b', all);
    const lines = [];
    const { rmSync } = fs;
    fs.rmSync = (f, o) => {
      if (f === path.join(a, 'hf')) throw new Error('EBUSY');
      return rmSync(f, o);
    };
    try {
      sweep(root, null, (l) => lines.push(l));
      sweep(root, null, (l) => lines.push(l));
    } finally {
      fs.rmSync = rmSync;
    }
    assert.equal(audio(a).length, 3);
    assert.deepEqual(audio(b), []);
    assert.equal(lines.filter((l) => l.includes('EBUSY')).length, 1);
    sweep(root, null);
    assert.deepEqual(audio(a), []);
  });
  it('the session being recorded is never touched', () => {
    const live = session('live', all);
    sweep(root, live);
    assert.equal(audio(live).length, 3);
    assert.ok(fs.existsSync(path.join(live, 'hf')));
  });
});
