const fs = require('fs');
const path = require('path');
const os = require('os');
const vm = require('vm');
const assert = require('node:assert/strict');
const { test } = require('node:test');
const file = path.resolve(__dirname, '../../www/main/addons/voice-follow/engine/model-manager.js');

function fixture(t, type = 'renderer', model = null) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'vf-model-cache-test-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const profile = path.join(root, 'profile');
  const temporary = path.join(root, 'temporary');
  const pack = path.join(root, 'speech-pack', 'model.onnx');
  const app = {
    getPath: (name) => {
      assert.equal(name, 'userData');
      return profile;
    },
  };
  let downloads = 0;
  const mod = { exports: {} };
  vm.runInNewContext(`(function(require,module,process){${fs.readFileSync(file, 'utf8')}\n})`, {})(
    (id) => {
      if (id === 'electron') return type === 'browser' ? { app } : {};
      if (id === '@electron/remote') {
        assert.equal(type, 'renderer');
        return { app };
      }
      // speech-model.js: the shipped pack, or the reason there is none
      if (id === './speech-model')
        return { active: () => model || { onnx: pack, missing: undefined } };
      if (id === 'os') return { tmpdir: () => temporary };
      if (id === 'https')
        return {
          get: () => {
            downloads++;
            throw new Error('Network forbidden in this test');
          },
        };
      return require(id);
    },
    mod,
    { type, pid: process.pid },
  );
  function write(location) {
    fs.mkdirSync(path.dirname(location), { recursive: true });
    fs.writeFileSync(location, 'test model file');
  }
  return { manager: mod.exports, profile, temporary, pack, write, downloads: () => downloads };
}

test('Electron renderer resolves its persistent profile through remote.app', (t) => {
  const f = fixture(t);
  assert.equal(f.manager.modelDir(), path.join(f.profile, 'voice-follow'));
});
test('Electron main process retains its own app profile', (t) => {
  const f = fixture(t, 'browser');
  assert.equal(f.manager.modelDir(), path.join(f.profile, 'voice-follow'));
});
test('plain Node retains the temporary test fallback', (t) => {
  const f = fixture(t, null);
  assert.equal(f.manager.modelDir(), path.join(f.temporary, 'sttm', 'voice-follow'));
});
test('the shipped model pack is used as it is, with no download', async (t) => {
  const f = fixture(t);
  f.write(f.pack);
  assert.equal(f.manager.isReady(), true);
  assert.equal(await f.manager.ensureModel(), f.pack);
  assert.equal(f.downloads(), 0);
});
test('no model pack in the install: a clear reason, no other model, no download', async (t) => {
  const f = fixture(t, 'renderer', {
    onnx: null,
    missing: 'the speech model is not in this install',
  });
  assert.equal(f.manager.isReady(), false);
  await assert.rejects(
    f.manager.ensureModel(),
    /not in this install\. Please install SikhiToTheMax again/,
  );
  assert.equal(f.downloads(), 0);
});
test('a pack whose model file has gone is refused the same way', async (t) => {
  const f = fixture(t);
  assert.equal(f.manager.isReady(), false);
  await assert.rejects(f.manager.ensureModel(), /speech model file is missing/);
  assert.equal(f.downloads(), 0);
});
