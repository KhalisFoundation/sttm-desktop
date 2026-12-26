// STTM Data recordings go to Khalis's Azure Blob storage, the same container and append-only
// key (create, write and list; no read or delete) the Voice Autopilot Shadower uses, but in a
// folder of their own so the source is always clear:
//
//   sttm-data/<private|public>/<kirtan|raag_darbar|akhand_kirtan|dodra_kirtan|paath|sangat_paath>/<gurdwara>/<recording id>/
//   (akhand_kirtan is AKJ; before Dodra had its own kind, Dodra was recorded as akhand_kirtan too)
//   (recordings made before Bani sung as Kirtan became part of Kirtan are under sung_bani/)
//       <id>.wav             16 kHz mono 16-bit, as recorded
//       verse_timestamps.csv verseId,timestamp_seconds: the pangtis shown, by verse ID
//       human.jsonl          the same, as recorded
//       session.json         kind, Private/Public, mic, Gurdwara Sahib, consent, audio health
//       complete.json        written last: the recording is fully uploaded
//
// A recording is saved in parts of 10 minutes, each uploaded while the recording goes on. Every
// part is one such folder. In session.json, "series" is the id of the recording's first part and
// "part" counts 1, 2, 3...; the last part has "end" (why it ended). Pangti times in a part count
// from the start of that part's audio; the pangti already on screen when a part begins is its
// first row, marked "carried" in human.jsonl, at 0 seconds.
//
// A second copy goes to one Hugging Face dataset (hf-upload.js). uploaded.json in the
// recording folder keeps what has been sent, so an interrupted upload resumes.
//
// The audio is read and sent a few megabytes at a time (Azure block upload), and every body is
// handed to the window's fetch as a Blob: a Node buffer given to it directly held the app's
// window for about 4 seconds per 100 MB (measured), so a long recording froze the screen and
// the search box while it uploaded.
const fs = require('fs');
const path = require('path');

const SOURCE = 'sttm-data';
const ROOT = 'sttm-data';
const RATE = 16000;
// Files larger than this go up in blocks of this size.
const BLOCK_BYTES = 4 * 1024 * 1024;
const TYPES = {
  '.wav': 'audio/wav',
  '.csv': 'text/csv',
  '.json': 'application/json',
  '.jsonl': 'application/x-ndjson',
};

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

const slug = (x, d) =>
  String(x || '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40) || d;

// The pangtis the sevadaar showed, by verse ID and seconds from the start of the audio.
const verseCsv = (dir) => {
  const rows = readJsonl(path.join(dir, 'human.jsonl')).filter((h) => h.verseId != null);
  return `verseId,timestamp_seconds\n${rows.map((h) => `${h.verseId},${Number(h.t).toFixed(3)}`).join('\n')}\n`;
};

// Where a recording goes in the container. Anything not marked public is private.
const prefixOf = (id, session) => {
  const visibility = session.visibility === 'public' ? 'public' : 'private';
  const kind = slug(session.kind, 'other').replace(/-/g, '_');
  const gurdwara = slug((session.tester || {}).gurdwara, 'unknown-gurdwara');
  return [ROOT, visibility, kind, gurdwara, id].map(encodeURIComponent).join('/');
};

// What to give fetch as a request body. In the app's window a Blob costs nothing on the window's
// thread; outside it (the unit tests) the bytes go as they are.
const asBody = (bytes) =>
  typeof window !== 'undefined' && typeof window.Blob === 'function'
    ? new window.Blob([bytes])
    : bytes;

const configured = (url, sas) => Boolean(url && sas && !String(sas).startsWith('__'));

// The store answered and said no (an expired key, a full store): the error carries the status,
// so the queue can tell it from no connection.
const refused = (what, status) => Object.assign(new Error(`${what}: ${status}`), { status });

// Upload one finished recording. Returns the folder it went to; throws when offline.
// signal: an AbortSignal that stops the upload (the queue stops one that takes too long).
async function pushRecording(dir, { url, sas, fetchImpl, blockBytes = BLOCK_BYTES, signal } = {}) {
  if (!configured(url, sas)) throw new Error('uploads are off in this build');
  const baseFetch = fetchImpl || global.fetch;
  const doFetch = signal ? (u, init) => baseFetch(u, { ...init, signal }) : baseFetch;
  const id = path.basename(dir);
  const session = readJson(path.join(dir, 'session.json'), null);
  if (!session) throw new Error('no session.json');
  const wav = path.join(dir, 'audio', `${id}.wav`);
  if (!fs.existsSync(wav) || (fs.statSync(wav).size - 44) / 2 / RATE <= 1) {
    throw new Error('no audio to upload');
  }
  fs.writeFileSync(path.join(dir, 'verse_timestamps.csv'), verseCsv(dir));
  const prefix = prefixOf(id, session);
  const files = [
    ['session.json', path.join(dir, 'session.json')],
    ['human.jsonl', path.join(dir, 'human.jsonl')],
    ['verse_timestamps.csv', path.join(dir, 'verse_timestamps.csv')],
    [`${id}.wav`, wav],
  ];
  const doneFile = path.join(dir, 'uploaded.json');
  const done = readJson(doneFile, {});
  const target = (name) => `${url}/${prefix}/${encodeURIComponent(name)}`;
  const typeOf = (name) => TYPES[path.extname(name)] || 'application/octet-stream';
  const put = async (name, body) => {
    const r = await doFetch(`${target(name)}?${sas}`, {
      method: 'PUT',
      headers: {
        'content-type': typeOf(name),
        'content-length': String(body.length),
        'x-ms-blob-type': 'BlockBlob',
      },
      body: asBody(body),
    });
    if (!r.ok) throw refused(`upload ${name}`, r.status);
  };
  // A large file: each block is read (off the window's thread) and sent on its own, then the
  // list of blocks makes the blob. Nothing is visible in the container until that last step.
  const putInBlocks = async (name, full, size) => {
    const handle = await fs.promises.open(full, 'r');
    const ids = [];
    try {
      for (let at = 0; at < size; at += blockBytes) {
        const block = Buffer.alloc(Math.min(blockBytes, size - at));
        // eslint-disable-next-line no-await-in-loop
        const { bytesRead } = await handle.read(block, 0, block.length, at);
        if (bytesRead !== block.length) throw new Error(`upload ${name}: file ended early`);
        const blockId = Buffer.from(String(ids.length).padStart(6, '0')).toString('base64');
        // eslint-disable-next-line no-await-in-loop
        const r = await doFetch(
          `${target(name)}?comp=block&blockid=${encodeURIComponent(blockId)}&${sas}`,
          {
            method: 'PUT',
            headers: { 'content-length': String(block.length) },
            body: asBody(block),
          },
        );
        if (!r.ok) throw refused(`upload ${name} block ${ids.length}`, r.status);
        ids.push(blockId);
      }
    } finally {
      await handle.close();
    }
    const list = Buffer.from(
      `<?xml version="1.0" encoding="utf-8"?><BlockList>${ids
        .map((blockId) => `<Latest>${blockId}</Latest>`)
        .join('')}</BlockList>`,
    );
    const r = await doFetch(`${target(name)}?comp=blocklist&${sas}`, {
      method: 'PUT',
      headers: {
        'content-type': 'application/xml',
        'content-length': String(list.length),
        'x-ms-blob-content-type': typeOf(name),
      },
      body: asBody(list),
    });
    if (!r.ok) throw refused(`upload ${name} block list`, r.status);
  };
  // eslint-disable-next-line no-restricted-syntax
  for (const [name, full] of files) {
    if (fs.existsSync(full)) {
      const { size } = fs.statSync(full);
      if (done[name] !== size) {
        if (size > blockBytes) {
          // eslint-disable-next-line no-await-in-loop
          await putInBlocks(name, full, size);
        } else {
          // eslint-disable-next-line no-await-in-loop
          await put(name, await fs.promises.readFile(full));
        }
        done[name] = size;
        fs.writeFileSync(doneFile, JSON.stringify(done, null, 1));
      }
    }
  }
  const complete = Buffer.from(
    JSON.stringify({ source: SOURCE, id, files: Object.keys(done), at: new Date().toISOString() }),
  );
  await put('complete.json', complete);
  return prefix;
}

module.exports = { pushRecording, verseCsv, prefixOf, configured, asBody, SOURCE };
