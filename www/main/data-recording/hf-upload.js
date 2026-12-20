// Second copy of every STTM Data recording, in ONE private Hugging Face dataset that keeps
// growing: <namespace>/sttm-data. Each recording is one commit that adds one folder, with the
// same layout and file names as the Azure copy (azure-upload.js):
//
//   <private|public>/<kind>/<gurdwara>/<recording id>/
//       <id>.wav             16 kHz mono 16-bit, as recorded
//       verse_timestamps.csv verseId,timestamp_seconds: the pangtis shown, by verse ID
//       human.jsonl          the same, as recorded
//       session.json         kind, Private/Public, mic, Gurdwara Sahib, consent, audio health
//
// Uses the Hub's own HTTP API (preupload, git-lfs batch, one commit): no extra package. The
// write token is injected at build (VF_HF_TOKEN); without it this copy is simply skipped.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { prefixOf, verseCsv, asBody } = require('./azure-upload');

const HUB = 'https://huggingface.co';
const DATASET = 'sttm-data';
const FILES = (id) => ['session.json', 'human.jsonl', 'verse_timestamps.csv', `${id}.wav`];

const configured = (token) => Boolean(token && !String(token).startsWith('__'));

const readJson = (f, d) => {
  try {
    return JSON.parse(fs.readFileSync(f, 'utf8'));
  } catch (_) {
    return d;
  }
};

const sha256 = (file) =>
  new Promise((resolve, reject) => {
    const h = crypto.createHash('sha256');
    fs.createReadStream(file)
      .on('data', (c) => h.update(c))
      .on('end', () => resolve(h.digest('hex')))
      .on('error', reject);
  });

// The recording's folder inside the dataset: the Azure folder without its sttm-data/ root.
const folderOf = (id, session) => prefixOf(id, session).split('/').slice(1).join('/');

// An error that carries the HTTP status, so the caller can tell a rejected key from being offline.
const httpError = (what, status, body) => {
  const e = new Error(`${what} -> ${status} ${String(body || '').slice(0, 200)}`);
  e.status = status;
  return e;
};

const client = (token, doFetch) => {
  const api = async (url, init = {}) => {
    // A signed LFS step brings its own authorization; the token is never sent twice.
    const headers = { ...(init.headers || {}) };
    if (!Object.keys(headers).some((k) => k.toLowerCase() === 'authorization')) {
      headers.authorization = `Bearer ${token}`;
    }
    const r = await doFetch(url, { ...init, headers });
    if (!r.ok && r.status !== 409) {
      throw httpError(`${init.method || 'GET'} ${url}`, r.status, await r.text());
    }
    return r;
  };

  // Private, always. 409 = the dataset is already there.
  const ensureRepo = (repo) => {
    const [organization, name] = repo.split('/');
    return api(`${HUB}/api/repos/create`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ type: 'dataset', name, organization, private: true }),
    });
  };

  // git-lfs: ask where to put the file, PUT it (whole, or in parts), confirm it.
  const uploadLfs = async (repo, file, oid, size) => {
    const lfs = {
      accept: 'application/vnd.git-lfs+json',
      'content-type': 'application/vnd.git-lfs+json',
    };
    const batch = await (
      await api(`${HUB}/datasets/${repo}.git/info/lfs/objects/batch`, {
        method: 'POST',
        headers: lfs,
        body: JSON.stringify({
          operation: 'upload',
          transfers: ['basic', 'multipart'],
          hash_algo: 'sha256',
          objects: [{ oid, size }],
        }),
      })
    ).json();
    const obj = (batch.objects || [])[0] || {};
    if (obj.error) throw new Error(`lfs batch: ${obj.error.message}`);
    const up = obj.actions && obj.actions.upload;
    if (!up) return; // already stored
    const header = up.header || {};
    if (header.chunk_size) {
      const chunk = Number(header.chunk_size);
      // The part links are keyed by part number, zero-padded by the Hub ("00001"): keep the
      // key as given to read the link, and use its number for the position in the file.
      const parts = Object.keys(header)
        .filter((k) => /^\d+$/.test(k))
        .map((key) => ({ key, n: Number(key) }))
        .sort((x, y) => x.n - y.n);
      // Each part is read off the window's thread: reading them in one go held the app.
      const handle = await fs.promises.open(file, 'r');
      const etags = [];
      try {
        // eslint-disable-next-line no-restricted-syntax
        for (const { key, n } of parts) {
          const buf = Buffer.alloc(Math.min(chunk, size - (n - 1) * chunk));
          // eslint-disable-next-line no-await-in-loop
          const { bytesRead } = await handle.read(buf, 0, buf.length, (n - 1) * chunk);
          if (bytesRead !== buf.length) throw new Error(`lfs part ${n}: file ended early`);
          // eslint-disable-next-line no-await-in-loop
          const r = await doFetch(header[key], { method: 'PUT', body: asBody(buf) });
          if (!r.ok) throw httpError(`lfs part ${n}`, r.status);
          const etag = r.headers.get('etag');
          if (!etag) throw new Error(`lfs part ${n}: no etag in the reply`);
          etags.push({ partNumber: n, etag });
        }
      } finally {
        await handle.close();
      }
      await api(up.href, {
        method: 'POST',
        headers: lfs,
        body: JSON.stringify({ oid, parts: etags }),
      });
    } else {
      const r = await doFetch(up.href, {
        method: 'PUT',
        headers: header,
        body: asBody(await fs.promises.readFile(file)),
      });
      if (!r.ok) throw httpError('lfs put', r.status);
    }
    const verify = obj.actions && obj.actions.verify;
    if (verify) {
      await api(verify.href, {
        method: 'POST',
        headers: { ...lfs, ...(verify.header || {}) },
        body: JSON.stringify({ oid, size }),
      });
    }
  };

  // One commit with every file of the recording: small ones inline, the WAV through LFS.
  const commit = async (repo, files, summary) => {
    const pre = await (
      await api(`${HUB}/api/datasets/${repo}/preupload/main`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          files: files.map((f) => ({
            path: f.path,
            size: f.size,
            sample: f.sample.toString('base64'),
          })),
        }),
      })
    ).json();
    const modes = Object.fromEntries((pre.files || []).map((f) => [f.path, f.uploadMode]));
    const ops = [{ key: 'header', value: { summary } }];
    // eslint-disable-next-line no-restricted-syntax
    for (const f of files) {
      if (modes[f.path] === 'lfs') {
        // eslint-disable-next-line no-await-in-loop
        const oid = await sha256(f.file);
        // eslint-disable-next-line no-await-in-loop
        await uploadLfs(repo, f.file, oid, f.size);
        ops.push({ key: 'lfsFile', value: { path: f.path, algo: 'sha256', oid, size: f.size } });
      } else {
        ops.push({
          key: 'file',
          value: {
            path: f.path,
            content: fs.readFileSync(f.file).toString('base64'),
            encoding: 'base64',
          },
        });
      }
    }
    await api(`${HUB}/api/datasets/${repo}/commit/main`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-ndjson' },
      body: `${ops.map((o) => JSON.stringify(o)).join('\n')}\n`,
    });
  };

  return { ensureRepo, commit };
};

// Add one finished recording to the dataset. Returns where it went; throws when offline or
// when the key is rejected (error.status carries the HTTP status). Safe to repeat: the same
// files commit to the same folder.
// signal: an AbortSignal that stops the upload (the queue stops one that takes too long).
async function pushRecording(
  dir,
  { token, namespace = 'khalisfoundation', fetchImpl, signal } = {},
) {
  if (!configured(token)) throw new Error('Hugging Face copy is off in this build');
  const baseFetch = fetchImpl || global.fetch;
  const doFetch = signal ? (u, init) => baseFetch(u, { ...init, signal }) : baseFetch;
  const id = path.basename(dir);
  const session = readJson(path.join(dir, 'session.json'), null);
  if (!session) throw new Error('no session.json');
  const folder = folderOf(id, session);
  const csv = path.join(dir, 'verse_timestamps.csv');
  if (!fs.existsSync(csv)) fs.writeFileSync(csv, verseCsv(dir));
  const files = FILES(id)
    .map((name) => {
      const inAudio = path.join(dir, 'audio', name);
      return [name, fs.existsSync(inAudio) ? inAudio : path.join(dir, name)];
    })
    .filter(([, full]) => fs.existsSync(full))
    .map(([name, full]) => {
      const { size } = fs.statSync(full);
      const fd = fs.openSync(full, 'r');
      const sample = Buffer.alloc(Math.min(512, size));
      fs.readSync(fd, sample, 0, sample.length, 0);
      fs.closeSync(fd);
      return { file: full, path: `${folder}/${name}`, size, sample };
    });
  if (!files.some((f) => f.path.endsWith('.wav'))) throw new Error('no audio to push');
  const repo = `${namespace}/${DATASET}`;
  const hub = client(token, doFetch);
  await hub.ensureRepo(repo);
  await hub.commit(repo, files, `Add ${folder}`);
  const where = `${repo}/${folder}`;
  fs.writeFileSync(
    path.join(dir, 'hf-pushed.json'),
    JSON.stringify({ repo, folder, at: new Date().toISOString() }, null, 1),
  );
  return where;
}

module.exports = { pushRecording, folderOf, configured, DATASET };
