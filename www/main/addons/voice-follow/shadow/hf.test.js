// Which finished sessions the Hugging Face step takes: every recording, never a usage log.
// Run with: node --test www/main/addons/voice-follow/shadow/hf.test.js
const { describe, it, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const { ready } = require('./hf');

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
