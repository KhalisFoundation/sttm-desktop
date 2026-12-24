/* eslint-disable no-console */
// One command for a pull-request test build: `npm run pr-build` (or `node packaging/pr-build.js`
// on a fresh clone; it runs `npm ci` itself when node_modules is missing).
//
// It builds the production app (no dev watchers, React's production build) and packages it as
// an installer for this computer, with a version of its own, e.g. 9.3.3-pr2390.g61c9b20: the
// release in package.json, the pull request it belongs to, and the commit. That version is what
// app.getVersion() returns, so session.json, the Hugging Face upload and any telemetry say which
// PR build made them.
//
// The build is named "SikhiToTheMax PR <n>" with its own app id, so it installs next to the
// official STTM rather than over it, keeps its own settings, and never auto-updates (app.js:
// isPrBuild): the official release would replace it.
const { execSync } = require('child_process');
const fs = require('fs');
const path = require('path');
const https = require('https');

const ROOT = path.join(__dirname, '..');
const UPSTREAM = 'KhalisFoundation/sttm-desktop';
// The speech models and the speech/singing classifier go inside the installer (latest on the Hub).
// Both packs are Zipformer v1, as in the release (engine/speech-model.js): `speech-pack` is the
// full model, exported from its makers' weights by research/model-bench/export_zipformer_v1.py, and
// `speech-pack-stream` is the makers' own streaming export, for computers too slow for the full one.
// The full export is in a private repo and the makers' repo is gated: HF_TOKEN_MODELS must belong
// to an account that can read both. Files already in build-resources are used as they are.
const HUB = 'https://huggingface.co';
const RESOURCES = path.join(ROOT, 'build-resources', 'voice-follow');
const PACKS = [
  {
    dir: 'speech-pack',
    repo: 'jssaluja/sttm-zipformer-v1-ctc',
    files: {
      'zipformer-v1-ctc.fp32.onnx': 'zipformer-v1-ctc.fp32.onnx',
      'chars.model': 'chars.model',
    },
    model: {
      name: 'zipformer-v1',
      onnx: 'zipformer-v1-ctc.fp32.onnx',
      tokenizer: 'chars.model',
      blank: 0,
    },
  },
  {
    dir: 'speech-pack-stream',
    repo: 'Gurbani-AI-sevadaar/sttm-asr-zipformer-v1',
    files: {
      'onnx/ctc-streaming/int8/model.int8.onnx': 'model.int8.onnx',
      'chars.model': 'chars.model',
    },
    model: {
      name: 'zipformer-v1-stream',
      onnx: 'model.int8.onnx',
      tokenizer: 'chars.model',
      blank: 0,
      stream: { chunkFrames: 64, peekHoldRows: 3 },
    },
  },
];
const CLASSIFIER = 'audiomagic/yamnet-onnx';

const run = (cmd) => execSync(cmd, { cwd: ROOT, stdio: 'inherit' });
const out = (cmd) => execSync(cmd, { cwd: ROOT }).toString().trim();

const get = (url, headers = {}) =>
  new Promise((resolve, reject) => {
    https
      .get(url, { headers: { 'user-agent': 'sttm-pr-build', ...headers } }, (res) => {
        if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
          res.resume();
          const next = new URL(res.headers.location, url);
          // The token goes to the Hub only, not to the file store it redirects to.
          const { authorization, ...rest } = headers;
          resolve(get(next.toString(), next.host === new URL(url).host ? headers : rest));
          return;
        }
        if (res.statusCode !== 200) {
          let why = '';
          res.on('data', (chunk) => {
            why += chunk;
          });
          res.on('end', () =>
            reject(new Error(`GET ${url}: HTTP ${res.statusCode} ${why.slice(0, 200)}`)),
          );
          return;
        }
        resolve(res);
      })
      .on('error', reject);
  });

const json = async (url) => {
  // In GitHub Actions the job's token is sent, so the shared runners' rate limit does not apply.
  const auth = process.env.GITHUB_TOKEN
    ? { authorization: `Bearer ${process.env.GITHUB_TOKEN}` }
    : {};
  const res = await get(url, { accept: 'application/vnd.github+json', ...auth });
  return new Promise((resolve, reject) => {
    let body = '';
    res.on('data', (chunk) => {
      body += chunk;
    });
    res.on('end', () => resolve(JSON.parse(body)));
    res.on('error', reject);
  });
};

const download = async (repo, name, file, headers) => {
  if (fs.existsSync(file)) return;
  console.log(`Downloading ${repo}/${name}...`);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const part = `${file}.part`;
  const res = await get(`${HUB}/${repo}/resolve/main/${name}`, headers);
  await new Promise((resolve, reject) => {
    const w = fs.createWriteStream(part);
    res.pipe(w);
    w.on('finish', resolve);
    w.on('error', reject);
  });
  fs.renameSync(part, file);
};

// What Voice Autopilot needs beside the app (see engine/speech-model.js for the pack).
async function speechFiles() {
  const token = (process.env.HF_TOKEN_MODELS || '').trim();
  const auth = token ? { authorization: `Bearer ${token}` } : {};
  /* eslint-disable no-restricted-syntax, no-await-in-loop */
  for (const { dir, repo, files, model } of PACKS) {
    const pack = path.join(RESOURCES, dir);
    for (const [name, file] of Object.entries(files)) {
      await download(repo, name, path.join(pack, file), auth);
    }
    fs.writeFileSync(path.join(pack, 'model.json'), `${JSON.stringify(model, null, 2)}\n`);
  }
  /* eslint-enable no-restricted-syntax, no-await-in-loop */
  await download(CLASSIFIER, 'yamnet.onnx', path.join(RESOURCES, 'yamnet.onnx'));
}

// The pull request this branch is open as, on KhalisFoundation/sttm-desktop.
async function pullRequest() {
  const branch = out('git rev-parse --abbrev-ref HEAD');
  const remote = out('git remote get-url origin');
  const owner = (remote.match(/github\.com[:/]([^/]+)\//) || [])[1];
  if (!owner || branch === 'HEAD') {
    throw new Error(`cannot tell the PR: origin ${remote}, branch ${branch}`);
  }
  const prs = await json(
    `https://api.github.com/repos/${UPSTREAM}/pulls?state=all&head=${owner}:${branch}`,
  );
  if (!prs.length) throw new Error(`no pull request on ${UPSTREAM} from ${owner}:${branch}`);
  return prs[0].number;
}

async function main() {
  const major = Number(process.versions.node.split('.')[0]);
  if (major !== 18)
    throw new Error(`Node 18 is needed (nvm use 18.18), this is ${process.version}`);
  if (out('git status --porcelain --untracked-files=no')) {
    throw new Error('uncommitted changes: a PR build is made from a commit, so commit them first');
  }

  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  const pr = await pullRequest();
  const sha = out('git rev-parse --short=7 HEAD');
  const version = `${pkg.version}-pr${pr}.g${sha}`;
  const name = `${pkg.productName} PR ${pr}`;
  console.log(`\nPR build: ${name}, version ${version}\n`);

  if (!fs.existsSync(path.join(ROOT, 'node_modules'))) run('npm ci');
  await speechFiles();
  run('npm run build');

  const platform = { win32: '--win --x64', darwin: '--mac --dir' }[process.platform];
  if (!platform) throw new Error(`PR builds are made on Windows or macOS, not ${process.platform}`);
  const c = (k, v) => `-c.${k}="${v}"`;
  run(
    [
      'npx electron-builder',
      platform,
      '--publish never',
      c('extraMetadata.version', version),
      c('extraMetadata.productName', name),
      c('productName', name),
      c('appId', `org.khalisfoundation.sttm.pr${pr}`),
      c('nsis.artifactName', `SikhiToTheMaxSetup-${version}.\${ext}`),
      c('directories.output', `builds/pr${pr}`),
      process.platform === 'darwin' ? '-c.mac.identity=null' : '',
    ].join(' '),
  );
  console.log(`\nDone: builds/pr${pr}/ (version ${version})`);
  if (process.platform === 'win32') {
    console.log(`Install with builds\\pr${pr}\\SikhiToTheMaxSetup-${version}.exe,`);
    console.log(`or run it without installing: builds\\pr${pr}\\win-unpacked\\${name}.exe`);
  }
}

main().catch((e) => {
  console.error(`\npr-build failed: ${e.message}`);
  process.exit(1);
});
