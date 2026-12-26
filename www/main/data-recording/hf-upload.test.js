// Every STTM Data recording is also added to one private Hugging Face dataset, in the same
// folder layout as Azure. Network calls are faked; nothing leaves the machine.
// Run with: node --test www/main/data-recording/hf-upload.test.js
const { describe, it, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { pushRecording, folderOf, configured } = require('./hf-upload');

const makeRecording = (root, id, session, seconds = 3) => {
  const dir = path.join(root, id);
  fs.mkdirSync(path.join(dir, 'audio'), { recursive: true });
  const wav = Buffer.alloc(44 + 16000 * seconds * 2);
  wav.write('RIFF', 0);
  wav.write('WAVE', 8);
  fs.writeFileSync(path.join(dir, 'audio', `${id}.wav`), wav);
  fs.writeFileSync(
    path.join(dir, 'human.jsonl'),
    '{"t":0.5,"verseId":101}\n{"t":2,"verseId":102}\n',
  );
  fs.writeFileSync(path.join(dir, 'session.json'), JSON.stringify(session));
  return dir;
};

const reply = (status, body = {}) => ({
  ok: status >= 200 && status < 300,
  status,
  json: async () => body,
  text: async () => JSON.stringify(body),
  headers: { get: () => null },
});

describe('hf-upload.pushRecording', () => {
  let root;
  let calls;
  let fail;
  const fetchImpl = async (url, init) => {
    const u = String(url);
    calls.push({ url: u, init });
    if (fail && u.includes(fail.match)) return reply(fail.status, { error: 'no' });
    if (u.endsWith('/api/repos/create')) return reply(409);
    if (u.includes('/preupload/')) {
      const { files } = JSON.parse(init.body);
      return reply(200, {
        files: files.map((f) => ({
          path: f.path,
          uploadMode: f.path.endsWith('.wav') ? 'lfs' : 'regular',
        })),
      });
    }
    if (u.includes('/info/lfs/objects/batch')) {
      const { objects } = JSON.parse(init.body);
      return reply(200, {
        objects: [{ ...objects[0], actions: { upload: { href: 'https://lfs.example/put' } } }],
      });
    }
    return reply(200);
  };
  beforeEach(() => {
    calls = [];
    fail = null;
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'rec-hf-'));
  });
  afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

  const session = {
    kind: 'raag_darbar',
    visibility: 'public',
    tester: { gurdwara: 'Gurdwara Sahib Test' },
  };

  it('puts the recording in <visibility>/<kind>/<gurdwara>/<id>/ of the one dataset', async () => {
    const id = '2026-12-10T01-02-03-000Z';
    const dir = makeRecording(root, id, session);
    const where = await pushRecording(dir, { token: 'hf_x', fetchImpl });
    const folder = `public/raag_darbar/gurdwara-sahib-test/${id}`;
    assert.equal(folderOf(id, session), folder);
    assert.equal(where, `khalisfoundation/sttm-data/${folder}`);

    const create = JSON.parse(calls.find((c) => c.url.endsWith('/api/repos/create')).init.body);
    assert.deepEqual(create, {
      type: 'dataset',
      name: 'sttm-data',
      organization: 'khalisfoundation',
      private: true,
    });

    const commit = calls.find((c) =>
      c.url.endsWith('/datasets/khalisfoundation/sttm-data/commit/main'),
    );
    const ops = commit.init.body
      .trim()
      .split('\n')
      .map((l) => JSON.parse(l));
    const paths = ops.filter((o) => o.key !== 'header').map((o) => o.value.path);
    assert.deepEqual(paths.sort(), [
      `${folder}/${id}.wav`,
      `${folder}/human.jsonl`,
      `${folder}/session.json`,
      `${folder}/verse_timestamps.csv`,
    ]);
    assert.equal(ops.find((o) => o.key === 'lfsFile').value.path, `${folder}/${id}.wav`);
    const csv = ops.find((o) => o.value.path && o.value.path.endsWith('.csv')).value.content;
    assert.equal(
      Buffer.from(csv, 'base64').toString(),
      'verseId,timestamp_seconds\n101,0.500\n102,2.000\n',
    );
    assert.ok(fs.existsSync(path.join(dir, 'hf-pushed.json')));
    // The token goes to the Hub only, never to the signed storage address.
    const put = calls.find((c) => c.url === 'https://lfs.example/put');
    assert.equal((put.init.headers || {}).authorization, undefined);
  });

  it('a long recording goes up in parts, with the part links keyed as the Hub gives them', async () => {
    const id = '2026-12-13T01-02-03-000Z';
    const dir = makeRecording(root, id, session, 3); // 96,044 bytes
    const chunk = 40000;
    const parted = async (url, init) => {
      const u = String(url);
      if (u.includes('/info/lfs/objects/batch')) {
        calls.push({ url: u, init });
        const { objects } = JSON.parse(init.body);
        return reply(200, {
          objects: [
            {
              ...objects[0],
              actions: {
                upload: {
                  href: 'https://hub.example/complete',
                  header: {
                    chunk_size: String(chunk),
                    '00001': 'https://lfs.example/part/1',
                    '00002': 'https://lfs.example/part/2',
                    '00003': 'https://lfs.example/part/3',
                  },
                },
              },
            },
          ],
        });
      }
      if (u.startsWith('https://lfs.example/part/')) {
        calls.push({ url: u, init });
        return { ...reply(200), headers: { get: () => `"etag-${u.slice(-1)}"` } };
      }
      return fetchImpl(url, init);
    };
    await pushRecording(dir, { token: 'hf_x', fetchImpl: parted });
    const parts = calls.filter((c) => c.url.startsWith('https://lfs.example/part/'));
    assert.deepEqual(
      parts.map((c) => [c.url.slice(-1), c.init.body.length]),
      [
        ['1', chunk],
        ['2', chunk],
        ['3', 96044 - 2 * chunk],
      ],
    );
    const done = JSON.parse(calls.find((c) => c.url === 'https://hub.example/complete').init.body);
    assert.deepEqual(done.parts, [
      { partNumber: 1, etag: '"etag-1"' },
      { partNumber: 2, etag: '"etag-2"' },
      { partNumber: 3, etag: '"etag-3"' },
    ]);
    assert.ok(fs.existsSync(path.join(dir, 'hf-pushed.json')));
  });

  it('anything not marked public goes under private/', () => {
    assert.match(
      folderOf('x', { kind: 'paath', tester: {} }),
      /^private\/paath\/unknown-gurdwara\/x$/,
    );
  });

  it('Dodra has its own folder, AKJ stays under akhand_kirtan', () => {
    const tester = { gurdwara: 'Gurdwara Sahib Test' };
    assert.equal(
      folderOf('x', { kind: 'dodra_kirtan', visibility: 'public', tester }),
      'public/dodra_kirtan/gurdwara-sahib-test/x',
    );
    assert.equal(
      folderOf('x', { kind: 'akhand_kirtan', visibility: 'public', tester }),
      'public/akhand_kirtan/gurdwara-sahib-test/x',
    );
  });

  it('a rejected key throws with the status and leaves no pushed marker', async () => {
    const dir = makeRecording(root, 'a', session);
    fail = { match: '/commit/main', status: 403 };
    await assert.rejects(pushRecording(dir, { token: 'hf_x', fetchImpl }), (e) => e.status === 403);
    assert.ok(!fs.existsSync(path.join(dir, 'hf-pushed.json')));
  });

  it('is off without an injected token', async () => {
    assert.equal(configured('__VF_HF_TOKEN__'), false);
    assert.equal(configured(''), false);
    const dir = makeRecording(root, 'b', session);
    await assert.rejects(pushRecording(dir, { token: '__VF_HF_TOKEN__', fetchImpl }));
    assert.equal(calls.length, 0);
  });
});
