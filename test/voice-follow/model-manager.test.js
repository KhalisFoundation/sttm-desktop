// The speech model's large file: found, downloaded on demand, resumed, verified. A small server on this
// computer stands in for the internet.
const fs = require('fs');
const http = require('http');
const https = require('https');
const path = require('path');
const os = require('os');
const vm = require('vm');
const crypto = require('crypto');
const assert = require('node:assert/strict');
const { test } = require('node:test');

const ROOT = path.resolve(__dirname, '../..');
const ENGINE = path.join(ROOT, 'www/main/addons/voice-follow/engine');
const file = path.join(ENGINE, 'model-manager.js');
const CONTENT = crypto.randomBytes(300000);
const sha = (b) => crypto.createHash('sha256').update(b).digest('hex');

// serve(req, res, n): what the server does at its nth request.
async function fixture(t, { type = 'renderer', serve, model, stream = null } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'vf-model-manager-test-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const profile = path.join(root, 'profile');
  const temporary = path.join(root, 'temporary');
  const asked = [];
  let port = 0;
  if (serve) {
    const server = http.createServer((req, res) => {
      asked.push({ url: req.url, range: req.headers.range });
      serve(req, res, asked.length);
    });
    await new Promise((ok) => {
      server.listen(0, '127.0.0.1', ok);
    });
    port = server.address().port;
    t.after(() => {
      server.closeAllConnections();
      server.close();
    });
  }
  const source = {
    file: 'model.onnx',
    url: 'https://models.test/model.onnx',
    bytes: CONTENT.length,
    sha256: sha(CONTENT),
  };
  const active = model || { onnx: null, download: source };
  const app = {
    getPath: (name) => {
      assert.equal(name, 'userData');
      return profile;
    },
  };
  const mod = { exports: {} };
  const globals = { URL, setTimeout: (fn) => setTimeout(fn, 1) };
  vm.runInNewContext(
    `(function(require,module,process){${fs.readFileSync(file, 'utf8')}\n})`,
    globals,
  )(
    (id) => {
      if (id === 'electron') return type === 'browser' ? { app } : {};
      if (id === '@electron/remote') {
        assert.equal(type, 'renderer');
        return { app };
      }
      if (id === './speech-model') return { active: () => active, stream: () => stream };
      if (id === 'os') return { tmpdir: () => temporary };
      if (id === 'https')
        return {
          ...https,
          get: (url, options, done) => {
            assert.ok(serve, 'no download expected in this test');
            const { pathname } = new URL(url);
            return http.get({ ...options, host: '127.0.0.1', port, path: pathname }, done);
          },
        };
      return require(id);
    },
    mod,
    { type, pid: process.pid },
  );
  const models = path.join(profile, 'voice-follow', 'models');
  const dest = path.join(models, `${source.sha256.slice(0, 12)}-model.onnx`);
  return {
    manager: mod.exports,
    root,
    profile,
    temporary,
    models,
    dest,
    source,
    active,
    stream,
    asked,
  };
}

const whole = (req, res) => {
  const from = Number((/bytes=(\d+)-/.exec(req.headers.range || '') || [])[1] || 0);
  res.writeHead(from ? 206 : 200, { 'content-length': CONTENT.length - from });
  res.end(CONTENT.subarray(from));
};

test('Electron renderer resolves its persistent profile through remote.app', async (t) => {
  const f = await fixture(t);
  assert.equal(f.manager.modelDir(), path.join(f.profile, 'voice-follow'));
});
test('Electron main process retains its own app profile', async (t) => {
  const f = await fixture(t, { type: 'browser' });
  assert.equal(f.manager.modelDir(), path.join(f.profile, 'voice-follow'));
});
test('plain Node retains the temporary test fallback', async (t) => {
  const f = await fixture(t, { type: null });
  assert.equal(f.manager.modelDir(), path.join(f.temporary, 'sttm', 'voice-follow'));
});

test('a model file that lies beside its pack is used as it is, with no download', async (t) => {
  const f = await fixture(t, { model: { onnx: __filename } });
  assert.equal(f.manager.isReady(), true);
  assert.equal(f.manager.downloadMb(), 0);
  assert.equal(await f.manager.ensureModel(), __filename);
});
test('no model pack in the install: a clear reason, no download', async (t) => {
  const missing = 'the speech model is not in this install';
  const f = await fixture(t, { model: { onnx: null, missing } });
  assert.equal(f.manager.isReady(), false);
  await assert.rejects(
    f.manager.ensureModel(),
    /not in this install\. Please install SikhiToTheMax again/,
  );
});

test('nothing is downloaded by asking whether the model is here', async (t) => {
  const f = await fixture(t, { serve: whole });
  assert.equal(f.manager.isReady(), false);
  f.manager.downloadMb();
  assert.equal(f.asked.length, 0);
});
test('the first use downloads the model once, shows how far it is, and later uses do not', async (t) => {
  const f = await fixture(t, { serve: whole });
  const seen = [];
  const off = f.manager.onDownload((p) => seen.push(p && p.percent));
  // Two at the same time share one download.
  const [a, b] = await Promise.all([f.manager.ensureModel(), f.manager.ensureModel()]);
  assert.equal(a, f.dest);
  assert.equal(b, f.dest);
  assert.deepEqual(fs.readFileSync(f.dest), CONTENT);
  assert.equal(f.asked.length, 1);
  assert.ok(seen.includes(100));
  assert.equal(seen[seen.length - 1], null);
  assert.equal(f.manager.downloading(), null);
  off();
  assert.equal(f.manager.isReady(), true);
  assert.equal(await f.manager.ensureModel(), f.dest);
  assert.equal(f.asked.length, 1);
});
test('a relative redirect is followed', async (t) => {
  const f = await fixture(t, {
    serve: (req, res) => {
      if (req.url === '/cdn/file') whole(req, res);
      else res.writeHead(307, { location: '/cdn/file' }).end();
    },
  });
  await f.manager.ensureModel();
  assert.deepEqual(fs.readFileSync(f.dest), CONTENT);
});
test('a lost connection goes on from where it stopped', async (t) => {
  const f = await fixture(t, {
    serve: (req, res, n) => {
      if (n > 1) {
        whole(req, res);
        return;
      }
      res.writeHead(200, { 'content-length': CONTENT.length });
      res.write(CONTENT.subarray(0, 100000), () => setTimeout(() => res.destroy(), 50));
    },
  });
  await f.manager.ensureModel();
  assert.equal(f.asked.length, 2);
  assert.match(f.asked[1].range, /^bytes=[1-9]\d*-$/);
  assert.deepEqual(fs.readFileSync(f.dest), CONTENT);
});
test('a download the app was closed on goes on at the next start', async (t) => {
  const f = await fixture(t, { serve: whole });
  fs.mkdirSync(f.models, { recursive: true });
  fs.writeFileSync(`${f.dest}.part`, CONTENT.subarray(0, 120000));
  await f.manager.ensureModel();
  assert.equal(f.asked[0].range, 'bytes=120000-');
  assert.deepEqual(fs.readFileSync(f.dest), CONTENT);
});
test('a server that sends the whole file again is fine too', async (t) => {
  const f = await fixture(t, {
    serve: (req, res) => res.writeHead(200).end(CONTENT),
  });
  fs.mkdirSync(f.models, { recursive: true });
  fs.writeFileSync(`${f.dest}.part`, CONTENT.subarray(0, 120000));
  await f.manager.ensureModel();
  assert.deepEqual(fs.readFileSync(f.dest), CONTENT);
});
test('a file that is not the pinned one is never used', async (t) => {
  const other = Buffer.from(CONTENT);
  other[5] = (other[5] + 1) % 256;
  const f = await fixture(t, { serve: (req, res) => res.writeHead(200).end(other) });
  await assert.rejects(f.manager.ensureModel(), /did not verify/);
  assert.equal(f.manager.isReady(), false);
  assert.deepEqual(fs.readdirSync(f.models), []);
});
test('no internet: a few tries, a clear message, and the next Start can try again', async (t) => {
  let online = false;
  const f = await fixture(t, {
    serve: (req, res) => (online ? whole(req, res) : res.destroy()),
  });
  await assert.rejects(f.manager.ensureModel(), (e) => {
    assert.equal(e.code, 'MODEL_DOWNLOAD');
    assert.match(e.message, /Check the internet connection/);
    return true;
  });
  assert.equal(f.asked.length, 4);
  assert.equal(f.manager.downloading(), null);
  online = true;
  assert.equal(await f.manager.ensureModel(), f.dest);
});
test('a refusal is not asked for again and again', async (t) => {
  const f = await fixture(t, { serve: (req, res) => res.writeHead(401).end() });
  await assert.rejects(f.manager.ensureModel(), /server refused it \(HTTP 401\)/);
  assert.equal(f.asked.length, 1);
});
test('the model of an earlier version is removed, the other model of this one stays', async (t) => {
  const other = { file: 'light.onnx', bytes: 3, sha256: sha(Buffer.from('abc')) };
  const f = await fixture(t, { serve: whole, stream: { onnx: null, download: other } });
  const light = `${other.sha256.slice(0, 12)}-light.onnx`;
  fs.mkdirSync(f.models, { recursive: true });
  fs.writeFileSync(path.join(f.models, light), 'abc');
  fs.writeFileSync(path.join(f.models, '000000000000-old.onnx'), 'old');
  await f.manager.ensureModel();
  assert.deepEqual(fs.readdirSync(f.models).sort(), [light, path.basename(f.dest)].sort());
});

// The other speech model of this version, as large as the first one.
const LIGHT = { file: 'light.onnx', url: 'https://models.test/light.onnx' };
const both = (serve) => ({
  serve,
  stream: { onnx: null, download: { ...LIGHT, bytes: CONTENT.length, sha256: sha(CONTENT) } },
});
test('all models are downloaded, each once, without a progress bar for what nobody waits for', async (t) => {
  const f = await fixture(t, both(whole));
  await f.manager.ensureModel();
  assert.deepEqual(
    f.asked.map((a) => a.url),
    ['/model.onnx'],
  );
  const seen = [];
  f.manager.onDownload((p) => seen.push(p));
  await f.manager.fetchAll();
  await f.manager.fetchAll();
  assert.deepEqual(
    f.asked.map((a) => a.url),
    ['/model.onnx', '/light.onnx'],
  );
  assert.deepEqual(seen, []);
  assert.equal(f.manager.isReady(f.stream), true);
  await f.manager.ensureModel(f.stream); // changing to it: nothing left to download
  assert.equal(f.asked.length, 2);
});
test('changing to a model that is still on its way shows how far it is, and downloads it once', async (t) => {
  let go;
  const wait = new Promise((ok) => {
    go = ok;
  });
  const f = await fixture(
    t,
    both((req, res) => {
      if (req.url !== '/light.onnx') {
        whole(req, res);
        return;
      }
      res.writeHead(200, { 'content-length': CONTENT.length });
      res.write(CONTENT.subarray(0, 1000));
      wait.then(() => res.end(CONTENT.subarray(1000)));
    }),
  );
  await f.manager.ensureModel();
  const quiet = f.manager.fetchAll();
  const seen = [];
  f.manager.onDownload((p) => seen.push(p && p.percent));
  const asked = f.manager.ensureModel(f.stream);
  go();
  await Promise.all([quiet, asked]);
  assert.ok(seen.includes(100));
  assert.equal(seen[seen.length - 1], null);
  assert.equal(f.asked.filter((a) => a.url === '/light.onnx').length, 1);
});
test('the download screen lists each file: waiting, on its way with how far, then here', async (t) => {
  const f = await fixture(t, both(whole));
  const mb = Math.round(CONTENT.length / 1e6);
  assert.deepEqual(
    { ...f.manager.fileOf(f.active) },
    { state: 'waiting', percent: 0, mb: 0, totalMb: mb },
  );
  const states = new Set();
  const going = f.manager.download(f.source, f.dest, () =>
    states.add(f.manager.fileOf(f.active).state),
  );
  assert.equal(f.manager.fileOf(f.active).state, 'downloading');
  await going;
  assert.deepEqual([...states], ['downloading']);
  assert.deepEqual(
    { ...f.manager.fileOf(f.active) },
    { state: 'done', percent: 100, mb, totalMb: mb },
  );
  assert.equal(f.manager.fileOf(f.stream).state, 'waiting'); // the other model is not here yet
  // A model whose file came with the install is here, with nothing to download.
  assert.equal(f.manager.fileOf({ onnx: '/somewhere/model.onnx' }).state, 'done');
  assert.equal(f.asked.length, 1);
});

test('the size named before the first Start is that of all models', async (t) => {
  const size = (mb) => ({ bytes: mb * 1e6, sha256: sha(CONTENT) });
  const f = await fixture(t, {
    model: { onnx: null, download: { file: 'model.onnx', ...size(266) } },
    stream: { onnx: null, download: { ...LIGHT, ...size(71) } },
  });
  assert.equal(f.manager.downloadMb(), 337);
});

test('a downloaded file that the disk spoiled is removed, a good one stays', async (t) => {
  const f = await fixture(t, { serve: whole });
  await f.manager.ensureModel();
  await f.manager.removeIfDamaged(f.active);
  assert.equal(f.manager.isReady(), true);
  const spoiled = Buffer.from(CONTENT);
  spoiled[9] = (spoiled[9] + 1) % 256;
  fs.writeFileSync(f.dest, spoiled);
  await f.manager.removeIfDamaged(f.active);
  assert.equal(f.manager.isReady(), false);
});

test('the installers carry only the small files, from the revisions the app downloads from', () => {
  const files = require(path.join(ENGINE, 'model-files.js'));
  const read = (name) => fs.readFileSync(path.join(ROOT, name), 'utf8');
  ['.github/workflows/build-windows.yml', '.github/workflows/build-mac.yml'].forEach((name) => {
    const workflow = read(name);
    ['speech-pack', 'speech-pack-stream'].forEach((pack) => {
      const { url, file: large } = files[pack];
      assert.ok(workflow.includes(url.slice(0, url.lastIndexOf('/'))), `${name}: ${pack}`);
      assert.ok(!workflow.includes(large), `${name} fetches ${large}`);
    });
  });
  const small = ['model.json', 'chars.model'];
  const packs = JSON.parse(read('package.json')).build.extraResources.filter((r) => r.from);
  assert.deepEqual(
    packs.map((r) => [r.to, r.filter]),
    [
      ['voice-follow/speech-pack', small],
      ['voice-follow/speech-pack-stream', small],
    ],
  );
  assert.ok(!/\.onnx/.test(read('packaging/electron-builder.macArm.yml')));
});
