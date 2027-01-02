// What the uploader sends with recording on, and with only the usage log on (recording off).
// Run with: node --test www/main/addons/voice-follow/shadow/uploader.test.js
const { describe, it, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

// A configured upload target, and a fetch that only records what was sent.
const config = require('./config');

const sent = [];
let fails = () => false; // which sends Azure refuses
const realSas = config.UPLOAD_SAS;
const realFetch = global.fetch;

const session = (root, id, audio) => {
  const dir = path.join(root, id);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(
    path.join(dir, 'session.json'),
    JSON.stringify({ id, tester: { name: '', gurdwara: 'PC-1', id: 'pc-PC-1' }, audio }),
  );
  fs.writeFileSync(path.join(dir, 'human.jsonl'), '{}\n');
  if (audio !== false) fs.writeFileSync(path.join(dir, 'audio-000.wav'), 'RIFF');
  return dir;
};

describe('shadow uploader: recording off sends the usage log only', () => {
  let root;
  let uploader;
  beforeEach(() => {
    sent.length = 0;
    fails = () => false;
    config.UPLOAD_SAS = 'sv=test';
    global.fetch = async (url) => {
      if (fails(String(url))) return { ok: false, status: 500 };
      sent.push(decodeURIComponent(String(url).split('?')[0]));
      return { ok: true, status: 201 };
    };
    delete require.cache[require.resolve('./uploader')];
    // eslint-disable-next-line global-require
    uploader = require('./uploader');
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'vf-up-'));
    fs.writeFileSync(path.join(root, 'errors.log'), 'x\n');
  });
  afterEach(() => {
    uploader.stop();
    config.UPLOAD_SAS = realSas;
    global.fetch = realFetch;
    fs.rmSync(root, { recursive: true, force: true });
  });

  it('sends usage-log sessions and errors.log, never audio or recorded sessions', async () => {
    session(root, '2026-12-13T10-00-00-000Z', true); // recorded earlier, with recording on
    session(root, '2026-12-13T11-00-00-000Z', false); // usage log
    await uploader.flush(root, 2000, { audio: false });
    assert.ok(sent.some((u) => u.endsWith('/2026-12-13T11-00-00-000Z/human.jsonl')));
    assert.ok(sent.some((u) => u.endsWith('/errors.log')));
    assert.equal(
      sent.some((u) => u.includes('2026-12-13T10-00-00-000Z')),
      false,
    );
    assert.equal(
      sent.some((u) => u.endsWith('.wav')),
      false,
    );
  });

  it('with recording on, everything goes as before', async () => {
    session(root, '2026-12-13T10-00-00-000Z', true);
    await uploader.flush(root, 2000);
    assert.ok(sent.some((u) => u.endsWith('/audio-000.wav')));
    assert.ok(sent.some((u) => u.endsWith('/2026-12-13T10-00-00-000Z/human.jsonl')));
  });

  it('once everything is sent, the audio goes from this computer; if a send fails, it stays', async () => {
    const ok = session(root, '2026-12-13T10-00-00-000Z', true);
    const bad = session(root, '2026-12-13T12-00-00-000Z', true);
    fails = (url) => url.includes('T12-00') && url.includes('audio-000');
    await uploader.flush(root, 2000);
    assert.equal(fs.existsSync(path.join(ok, 'audio-000.wav')), false);
    assert.equal(fs.existsSync(path.join(bad, 'audio-000.wav')), true);
  });
});
