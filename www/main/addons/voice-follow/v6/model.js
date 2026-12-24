/* eslint-disable no-restricted-syntax, no-continue */ // a line-for-line port of the iPhone app's Swift: its loops are kept as they are so the two can be checked side by side
// The v6 model and its tracker files, kept in step with the latest commit of the public Hugging Face
// repo: the file list (paths, sizes, content hashes) is read on every start and a file is fetched
// again only when it changed. The tracker files ship with the model because the index is built
// with the model's tokenizer.
const fs = require('fs');
const path = require('path');
const https = require('https');

const REPO = 'jssaluja/sggs-asr-sravaani-v6-onnx';
const MODEL_FILE = 'sggs-asr-sravaani-v6.int8.onnx';
const WORDS_FILE = 'words.txt'; // the bani corpus's words, for the text the panel shows (beam.js)
const TRACKER_DIR = 'tracker';

function getJson(url) {
  return new Promise((resolve, reject) => {
    https
      .get(url, (res) => {
        if (res.statusCode !== 200) {
          res.resume();
          reject(new Error(`${url}: HTTP ${res.statusCode}`));
          return;
        }
        let body = '';
        res.setEncoding('utf8');
        res.on('data', (c) => {
          body += c;
        });
        res.on('end', () => {
          try {
            resolve(JSON.parse(body));
          } catch (e) {
            reject(e);
          }
        });
      })
      .on('error', reject);
  });
}

function download(url, dest, onBytes, redirects = 0) {
  return new Promise((resolve, reject) => {
    if (redirects > 5) {
      reject(new Error('too many redirects'));
      return;
    }
    https
      .get(url, (res) => {
        if ([301, 302, 303, 307, 308].includes(res.statusCode) && res.headers.location) {
          res.resume();
          const next = new URL(res.headers.location, url).toString();
          resolve(download(next, dest, onBytes, redirects + 1));
          return;
        }
        if (res.statusCode !== 200) {
          res.resume();
          reject(new Error(`download failed: HTTP ${res.statusCode}`));
          return;
        }
        const tmp = `${dest}.part`;
        fs.mkdirSync(path.dirname(dest), { recursive: true });
        const out = fs.createWriteStream(tmp);
        res.on('data', (chunk) => onBytes(chunk.length));
        res.pipe(out);
        out.on('finish', () =>
          out.close(() => {
            try {
              fs.renameSync(tmp, dest);
              resolve(dest);
            } catch (e) {
              reject(e);
            }
          }),
        );
        out.on('error', reject);
      })
      .on('error', reject);
  });
}

// Make <dir> hold the repo's latest model and tracker files. onProgress(0..1) while downloading.
// Returns { model, words, tracker, revision }.
async function ensureV6(dir, onProgress) {
  const info = await getJson(`https://huggingface.co/api/models/${REPO}`);
  const revision = info.sha;
  const tree = await getJson(
    `https://huggingface.co/api/models/${REPO}/tree/${revision}?recursive=true`,
  );
  const wanted = tree.filter(
    (f) =>
      f.type === 'file' &&
      (f.path === MODEL_FILE || f.path === WORDS_FILE || f.path.startsWith(`${TRACKER_DIR}/`)),
  );
  for (const name of [MODEL_FILE, WORDS_FILE]) {
    if (!wanted.some((f) => f.path === name)) throw new Error(`${REPO} has no ${name}`);
  }
  const manifestFile = path.join(dir, 'manifest.json');
  let manifest = {};
  try {
    manifest = JSON.parse(fs.readFileSync(manifestFile, 'utf8'));
  } catch (_) {
    manifest = {};
  }
  const id = (f) => (f.lfs ? f.lfs.oid : f.oid);
  const stale = wanted.filter((f) => {
    const local = path.join(dir, f.path);
    return (
      manifest[f.path] !== id(f) || !fs.existsSync(local) || fs.statSync(local).size !== f.size
    );
  });
  const total = stale.reduce((a, f) => a + f.size, 0);
  const done = { bytes: 0 };
  const onBytes = (n) => {
    done.bytes += n;
    if (onProgress && total) onProgress(done.bytes / total);
  };
  for (const f of stale) {
    // eslint-disable-next-line no-await-in-loop
    await download(
      `https://huggingface.co/${REPO}/resolve/${revision}/${f.path}`,
      path.join(dir, f.path),
      onBytes,
    );
    if (fs.statSync(path.join(dir, f.path)).size !== f.size)
      throw new Error(`${f.path} is incomplete`);
    manifest[f.path] = id(f);
    fs.writeFileSync(manifestFile, JSON.stringify(manifest, null, 1));
  }
  return {
    model: path.join(dir, MODEL_FILE),
    words: path.join(dir, WORDS_FILE),
    tracker: path.join(dir, TRACKER_DIR),
    revision,
  };
}

module.exports = { ensureV6, REPO };
