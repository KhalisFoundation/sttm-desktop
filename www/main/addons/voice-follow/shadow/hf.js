// Second copy of every finished session on Hugging Face, exactly as the team's other
// recordings are stored (Jaspal's scripts/push_sttm_desktop_recording.py): one private
// dataset repo per recording, <namespace>/sttm_desktop_<timestamp>, with
//   data/train-00000-of-00001.parquet  the one-row shard datasets' push_to_hub writes
//                                      (source_url, audio{bytes,path} at 16 kHz, duration,
//                                      with the "huggingface" features metadata)
//   verse_timestamps.csv               verseId,timestamp_seconds
//   README.md                          the same front matter
// so `load_dataset(repo)` gives the same columns as every other recording. Everything of
// ours goes under sttm/ (the CSV as that script takes it, our timelines, the
// score), where datasets does not look.
//
// Uploads use the Hub's own HTTP API (preupload, git-lfs batch, one commit): no extra
// package, nothing spawned. The result is remembered in hf-pushed.json.
//
// This is only a second copy (uploader.js sends every file to Azure, whatever its size), so it
// must never get in the sevadaar's way:
//   - nothing is built or pushed while a program is on;
//   - after a failure the next try waits longer each time, and another recording goes first.
// A recording with no sound in it is left out (hf-skipped.json), and its build files are removed.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { HF_NAMESPACE } = require('./config');
const { sessionToFlac, flacSeconds, RATE } = require('./flac');
const { parquetWrite, ByteWriter } = require('./vendor/hyparquet-writer');

const HUB = 'https://huggingface.co';
const TICK_MS = 2 * 60 * 1000;
const NO_AUDIO = 'no audio to push';
const MAX_WAIT_MS = 60 * 60 * 1000;
const { fetch } = global; // renderer only (Web Audio is needed for the audio anyway)

let root = null;
let timer = null;
let busy = false;
let tokenFn = () => '';
let log = () => {};
// Recording was turned off (Settings): nothing more is pushed until start() again.
let stopped = false;
// After a failure: how many in a row, when to try again, and how often each recording failed.
let failures = 0;
let retryAt = 0;
const failed = new Map();

const readJson = (f, d) => {
  try {
    return JSON.parse(fs.readFileSync(f, 'utf8'));
  } catch (_) {
    return d;
  }
};
const readJsonl = (f) => {
  try {
    return fs
      .readFileSync(f, 'utf8')
      .split('\n')
      .filter(Boolean)
      .map((l) => JSON.parse(l));
  } catch (_) {
    return [];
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
const fmtDuration = (s) =>
  `${Math.floor(Math.round(s) / 60)}:${String(Math.round(s) % 60).padStart(2, '0')}`;
const collectionOf = (name) =>
  String(name || 'unknown_gurdwara')
    .trim()
    .toLowerCase()
    .split(/\s+/)
    .join('_');

const readme = ({ timestamp, collection, duration, datasetType, app }) => `---
license: cc-by-4.0
tags:
  - audio
  - gurbani
collection: ${collection}
duration: ${duration.toFixed(2)}
video_title: "STTM Desktop Recording ${timestamp}"
text_source: verse_dataset
dataset_type: ${datasetType}
app_version: "${app}"
approved_count: 0
total_segments: 0
auto_approved_count: 0
---

# STTM Desktop Recording: ${timestamp}

Audio captured from STTM Desktop (Voice-Follow experimental build).

## Metadata

| Field | Value |
|-------|-------|
| **Audio Duration** | ${fmtDuration(duration)} |
| **Sample Rate** | ${RATE} Hz |
| **Channels** | Mono |
| **Collection** | ${collection} |
| **STTM Desktop** | ${app} |

## Files

| File | Description |
|------|-------------|
| verse_timestamps.csv | verseId,timestamp_seconds rows |
| sttm/ | Voice-Follow: the CSV as push_sttm_desktop_recording.py takes it, session timelines, score, and mic.flac (the laptop's own microphone, when a line-in was too hot or silent) |
`;

// The parquet shard datasets' push_to_hub writes for Dataset.from_dict({source_url, audio,
// duration}).cast_column('audio', Audio(16000)): one row, the audio bytes embedded, and the
// "huggingface" key-value metadata that makes load_dataset decode the column as Audio.
function parquetShard(flacFile, timestamp, duration) {
  const flac = fs.readFileSync(flacFile);
  const features = {
    info: {
      features: {
        source_url: { dtype: 'string', _type: 'Value' },
        audio: { sampling_rate: RATE, _type: 'Audio' },
        duration: { dtype: 'float64', _type: 'Value' },
      },
    },
  };
  const writer = new ByteWriter();
  parquetWrite({
    writer,
    columnData: [
      { name: 'source_url', data: [`local://sttm-desktop/recordings/${timestamp}`] },
      { name: 'audio', data: [{ bytes: new Uint8Array(flac), path: `${timestamp}.flac` }] },
      { name: 'duration', data: [duration] },
    ],
    schema: [
      { name: 'schema', num_children: 3 },
      {
        name: 'source_url',
        type: 'BYTE_ARRAY',
        converted_type: 'UTF8',
        repetition_type: 'OPTIONAL',
      },
      { name: 'audio', repetition_type: 'OPTIONAL', num_children: 2 },
      { name: 'bytes', type: 'BYTE_ARRAY', repetition_type: 'OPTIONAL' },
      { name: 'path', type: 'BYTE_ARRAY', converted_type: 'UTF8', repetition_type: 'OPTIONAL' },
      { name: 'duration', type: 'DOUBLE', repetition_type: 'OPTIONAL' },
    ],
    kvMetadata: [{ key: 'huggingface', value: JSON.stringify(features) }],
    codec: 'UNCOMPRESSED',
  });
  return Buffer.from(writer.getBuffer());
}

// paath when a Bani (Nitnem, Sukhmani Sahib, Rehras...) was on screen for most of the time
// Gurbani was shown, kirtan otherwise: the same two labels the team's recorder offers.
const datasetTypeOf = (dir) => {
  const rows = readJsonl(path.join(dir, 'human.jsonl'));
  let bani = 0;
  let other = 0;
  rows.forEach((h, i) => {
    const next = rows[i + 1];
    const span = next ? Math.max(0, Number(next.t) - Number(h.t)) : 0;
    if (h.bani != null) bani += span;
    else if (h.shabadId != null || h.ceremony != null) other += span;
  });
  return bani > other ? 'paath' : 'kirtan';
};

// verseId,timestamp_seconds: every verse the sevadaar had on screen, when it went up.
const verseCsv = (dir) => {
  const rows = readJsonl(path.join(dir, 'human.jsonl')).filter((h) => h.verseId != null);
  return `verseId,timestamp_seconds\n${rows.map((h) => `${h.verseId},${Number(h.t).toFixed(3)}`).join('\n')}\n`;
};

async function api(token, url, init = {}) {
  // An action's own headers win (a signed LFS step brings its own authorization);
  // Headers is case-insensitive, so the token is never sent twice.
  const headers = new Headers(init.headers || {});
  if (!headers.has('authorization')) headers.set('authorization', `Bearer ${token}`);
  const r = await fetch(url, { ...init, headers });
  if (!r.ok && r.status !== 409)
    throw new Error(
      `${init.method || 'GET'} ${url} -> ${r.status} ${(await r.text()).slice(0, 200)}`,
    );
  return r;
}

async function ensureRepo(token, repo) {
  const [organization, name] = repo.split('/');
  await api(token, `${HUB}/api/repos/create`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ type: 'dataset', name, organization, private: true }),
  });
}

// git-lfs: ask where to put the file, PUT it (whole, or in parts), confirm it.
async function uploadLfs(token, repo, file, oid, size) {
  const lfs = {
    accept: 'application/vnd.git-lfs+json',
    'content-type': 'application/vnd.git-lfs+json',
  };
  const batch = await (
    await api(token, `${HUB}/datasets/${repo}.git/info/lfs/objects/batch`, {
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
    // The part links are keyed by part number, zero-padded by the Hub ("00001"): the key as given
    // reads the link, its number gives the position in the file. (As STTM Data, PR #2380.)
    const parts = Object.keys(header)
      .filter((k) => /^\d+$/.test(k))
      .map((key) => ({ key, n: Number(key) }))
      .sort((a, b) => a.n - b.n);
    const fd = fs.openSync(file, 'r');
    const etags = [];
    try {
      // eslint-disable-next-line no-restricted-syntax
      for (const { key, n } of parts) {
        const buf = Buffer.alloc(Math.min(chunk, size - (n - 1) * chunk));
        fs.readSync(fd, buf, 0, buf.length, (n - 1) * chunk);
        // eslint-disable-next-line no-await-in-loop
        const r = await fetch(header[key], { method: 'PUT', body: buf });
        if (!r.ok) throw new Error(`lfs part ${n} -> ${r.status}`);
        const etag = r.headers.get('etag');
        if (!etag) throw new Error(`lfs part ${n}: no etag in the reply`);
        etags.push({ partNumber: n, etag });
      }
    } finally {
      fs.closeSync(fd);
    }
    await api(token, up.href, {
      method: 'POST',
      headers: lfs,
      body: JSON.stringify({ oid, parts: etags }),
    });
  } else {
    const r = await fetch(up.href, { method: 'PUT', headers: header, body: fs.readFileSync(file) });
    if (!r.ok) throw new Error(`lfs put -> ${r.status}`);
  }
  const verify = obj.actions && obj.actions.verify;
  if (verify) {
    await api(token, verify.href, {
      method: 'POST',
      headers: { ...lfs, ...(verify.header || {}) },
      body: JSON.stringify({ oid, size }),
    });
  }
}

// One commit with every file: small ones inline, the audio as an LFS pointer.
async function commit(token, repo, files, summary) {
  const pre = await (
    await api(token, `${HUB}/api/datasets/${repo}/preupload/main`, {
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
      await uploadLfs(token, repo, f.file, oid, f.size);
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
  await api(token, `${HUB}/api/datasets/${repo}/commit/main`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-ndjson' },
    body: `${ops.map((o) => JSON.stringify(o)).join('\n')}\n`,
  });
}

const isAudio = (f) => /^audio-(pre|\d+)\.(wav|webm)$/.test(f);

const noAudio = (dir) =>
  !fs.readdirSync(dir).some((f) => isAudio(f) && fs.statSync(path.join(dir, f)).size > 0);

// Leaves a recording out for good. Only the build files go; its audio is not touched.
function skip(dir, reason) {
  fs.writeFileSync(
    path.join(dir, 'hf-skipped.json'),
    JSON.stringify({ reason, at: new Date().toISOString() }, null, 1),
  );
  fs.rmSync(path.join(dir, 'hf'), { recursive: true, force: true });
  log(`hf: ${path.basename(dir)}: left out (${reason})`);
}

// Builds the recording files in the session folder and pushes them. Idempotent.
async function pushSession(dir, token, namespace = HF_NAMESPACE) {
  const timestamp = path.basename(dir);
  const session = readJson(path.join(dir, 'session.json'), {});
  const collection = collectionOf((session.tester || {}).gurdwara);
  // Build files live in <dir>/hf/ (never uploaded to Azure; removed once pushed).
  const out = path.join(dir, 'hf');
  fs.mkdirSync(out, { recursive: true });
  const flacFile = path.join(out, `${timestamp}.flac`);
  const shard = path.join(out, 'train-00000-of-00001.parquet');
  let duration;
  if (fs.existsSync(flacFile)) duration = flacSeconds(flacFile);
  else {
    fs.rmSync(shard, { force: true }); // built from other audio (an older build's WAV)
    duration = await sessionToFlac(dir, flacFile);
  }
  if (!(duration > 1)) throw new Error(NO_AUDIO);
  // The laptop's own microphone, when it was used (standby.js). The recording goes up without it if
  // it cannot be read.
  const micFile = path.join(out, 'mic.flac');
  if (!fs.existsSync(micFile)) {
    try {
      if (!(await sessionToFlac(dir, micFile, 'mic'))) fs.rmSync(micFile, { force: true });
    } catch (_) {
      fs.rmSync(micFile, { force: true });
    }
  }
  const datasetType = datasetTypeOf(dir);
  fs.writeFileSync(path.join(out, `${timestamp}.csv`), verseCsv(dir));
  fs.writeFileSync(
    path.join(out, 'README.md'),
    readme({ timestamp, collection, duration, datasetType, app: session.app }),
  );
  // The Hugging Face copy of session.json carries no personal names: the sevadaar's name, the
  // computer's name and its login are removed (as in the Oct 27 backfill); the Gurdwara stays.
  const shared = JSON.parse(JSON.stringify(session));
  if (shared.tester) delete shared.tester.name;
  if (shared.machine) {
    delete shared.machine.host;
    delete shared.machine.user;
  }
  fs.writeFileSync(path.join(out, 'session.json'), JSON.stringify(shared, null, 1));
  if (!fs.existsSync(shard)) fs.writeFileSync(shard, parquetShard(flacFile, timestamp, duration));
  const repo = `${namespace}/sttm_desktop_${timestamp.replace(/-/g, '_')}`;
  const entry = (file, p) => {
    const full = fs.existsSync(path.join(out, file)) ? path.join(out, file) : path.join(dir, file);
    const { size } = fs.statSync(full);
    const fd = fs.openSync(full, 'r');
    const sample = Buffer.alloc(Math.min(512, size));
    fs.readSync(fd, sample, 0, sample.length, 0);
    fs.closeSync(fd);
    return { file: full, path: p, size, sample };
  };
  const files = [
    entry('train-00000-of-00001.parquet', 'data/train-00000-of-00001.parquet'),
    entry(`${timestamp}.csv`, 'verse_timestamps.csv'),
    entry('README.md', 'README.md'),
    entry(`${timestamp}.csv`, `sttm/${timestamp}.csv`),
    ...[
      'session.json',
      'score.json',
      'human.jsonl',
      'zipformer.jsonl',
      'sidak.jsonl',
      'zipformer-events.jsonl',
      'sidak-events.jsonl',
      'events.jsonl',
      'activity.jsonl',
    ]
      .filter((f) => fs.existsSync(path.join(dir, f)))
      .map((f) => entry(f, `sttm/${f}`)),
    ...(fs.existsSync(micFile) ? [entry('mic.flac', 'sttm/mic.flac')] : []),
  ];
  await ensureRepo(token, repo);
  await commit(
    token,
    repo,
    files,
    `STTM Desktop recording ${timestamp} (${fmtDuration(duration)})`,
  );
  fs.writeFileSync(
    path.join(dir, 'hf-pushed.json'),
    JSON.stringify({ repo, duration, datasetType, at: new Date().toISOString() }, null, 1),
  );
  return repo;
}

// A session is ready once it is over and scored (score.json written) and not yet pushed.
// It does not wait for Azure: the two copies are independent.
// A usage log (session.json says audio: false, written with recording off) has no audio and is
// never pushed; left in the list it would fail every tick and hold back every recording after
// it. Only that exact mark skips a session: one with no mark (every session from before the
// usage log existed) or an unreadable session.json is still pushed.
const ready = (dir) =>
  fs.existsSync(path.join(dir, 'score.json')) &&
  !fs.existsSync(path.join(dir, 'hf-pushed.json')) &&
  !fs.existsSync(path.join(dir, 'hf-skipped.json')) &&
  readJson(path.join(dir, 'session.json'), {}).audio !== false;

// push and now are replaced in the tests.
async function drain({ push = pushSession, now = Date.now } = {}) {
  const token = (tokenFn() || '').trim();
  if (stopped || busy || !root || !token || !fs.existsSync(root)) return;
  const bus = require('./bus'); // eslint-disable-line global-require
  if (bus.sessionDir() || now() < retryAt) return; // a program is on, or waiting after a failure
  busy = true;
  try {
    const tries = (d) => failed.get(d) || 0;
    const dirs = fs
      .readdirSync(root)
      .map((id) => path.join(root, id))
      .filter((d) => fs.statSync(d).isDirectory() && ready(d))
      .sort((x, y) => tries(x) - tries(y) || (x < y ? -1 : 1));
    // eslint-disable-next-line no-restricted-syntax
    for (const dir of dirs) {
      if (stopped || bus.sessionDir()) break;
      try {
        if (noAudio(dir)) {
          skip(dir, 'no audio');
        } else {
          // eslint-disable-next-line no-await-in-loop
          const repo = await push(dir, token);
          failures = 0;
          failed.delete(dir);
          log(`hf: pushed ${path.basename(dir)} -> ${repo}`);
        }
      } catch (e) {
        if (e.message === NO_AUDIO) {
          skip(dir, 'no audio'); // files with no sound in them: trying again changes nothing
          continue; // eslint-disable-line no-continue
        }
        failed.set(dir, tries(dir) + 1);
        retryAt = now() + Math.min(MAX_WAIT_MS, TICK_MS * 2 ** failures);
        failures += 1;
        log(`hf: ${path.basename(dir)}: ${e.message}`);
        break; // offline or rejected: try again later, another recording first
      }
    }
  } finally {
    busy = false;
  }
}

function start(shadowRoot, getToken, logger) {
  stopped = false;
  root = shadowRoot;
  tokenFn = getToken || tokenFn;
  log = logger || log;
  if (timer) return;
  failures = 0;
  retryAt = 0;
  drain();
  timer = setInterval(drain, TICK_MS);
}

// Recording turned off: stop the timer; a push already under way finishes, no new one starts.
function stop() {
  stopped = true;
  clearInterval(timer);
  timer = null;
}

module.exports = { start, stop, drain, pushSession, uploadLfs, verseCsv, collectionOf, ready };
