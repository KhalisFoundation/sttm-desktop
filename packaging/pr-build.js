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
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const https = require('https');

const ROOT = path.join(__dirname, '..');
const UPSTREAM = 'KhalisFoundation/sttm-desktop';
// The speech models and the speech/singing classifier go inside the installer. `speech-pack` and
// `speech-pack-stream` are the release's own Zipformer v1 packs, the same files as in the build
// workflows; `speech-pack-sidak` is the A/B's other full model and is only ever in PR builds
// (streaming is always Zipformer v1). Every file is pinned by revision and SHA-256, so a build never
// carries another model than it says; a file already in build-resources is used if it is the right one.
// The release's packs are private: HF_TOKEN_MODELS must belong to an account that can read them.
const HUB = 'https://huggingface.co';
const RESOURCES = path.join(ROOT, 'build-resources', 'voice-follow');
const CHARS = 'c8ffdf215c19c1c2c1d11e8bc3a7b69604198da93bfb0c466acc36bed2be4950';
const SIDAK = 'speech-pack-sidak';
const PACKS = [
  {
    dir: 'speech-pack',
    repo: 'khalisfoundation/sttm-zipformer-v1-ctc',
    revision: '6944c14213d7773c48f0b96a2ff61693a9f6d188',
    files: {
      'model.json': '329a061b7fff961880d9626341fb7a9720a8fd15e74e95388d8d4057f76d30d4',
      'chars.model': CHARS,
      'zipformer-v1-ctc.fp32.onnx':
        '5d323bb044b885fceaee8e9255d033c02f2dcfc96f2ad7c21980a62ddf222a3b',
    },
  },
  {
    dir: 'speech-pack-stream',
    repo: 'khalisfoundation/sttm-zipformer-v1-stream',
    revision: '7e5f1fe2fd8aa68a060419fd727ede1ca9988b2f',
    files: {
      'model.json': '8836fb134561e5b43f3103e0b57733a0b4eeb348c0a679b883e53e5bdc2d48d3',
      'chars.model': CHARS,
      'zipformer-v1-stream.int8.onnx':
        '7ba02d1b02f1b948603e203b7df2d611fb3e92e3fec5501e4f8f9e18fea525b4',
    },
  },
  {
    dir: SIDAK,
    repo: 'SidakAI/sidak-zip-v1',
    revision: '9ba4dadc8f3ad9eee965a56c9b05beeb92b4f4ba',
    files: {
      'model.json': 'abf4264abd396a9e0630d1b9cb71856918f96d22b802875e1f1221296aebbc4b',
      'chars.model': CHARS,
      'zipformer-v1-ctc.fp32.onnx':
        'ce216f5f9ba241b429ad6318f7133d93059d449a5818c22db9a24503693aab5a',
    },
  },
];
const CLASSIFIER = {
  repo: 'audiomagic/yamnet-onnx',
  revision: 'f25b741c2f0bdc6d7e6db24b5fddda23347dbafd',
  sum: 'd3835ffbbd4a1bb3e777f0ca217b5007907f5171dd5d17c4236b95b2af8f908e',
};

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

const sha256 = (file) =>
  new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha256');
    fs.createReadStream(file)
      .on('data', (chunk) => hash.update(chunk))
      .on('end', () => resolve(hash.digest('hex')))
      .on('error', reject);
  });

const download = async (repo, revision, name, sum, file, headers) => {
  if (fs.existsSync(file) && (await sha256(file)) === sum) return;
  console.log(`Downloading ${repo}/${name}...`);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const part = `${file}.part`;
  const res = await get(`${HUB}/${repo}/resolve/${revision}/${name}`, headers);
  await new Promise((resolve, reject) => {
    const w = fs.createWriteStream(part);
    res.pipe(w);
    w.on('finish', resolve);
    w.on('error', reject);
  });
  if ((await sha256(part)) !== sum) throw new Error(`${repo}/${name}: not the expected file`);
  fs.renameSync(part, file);
};

// What Voice Autopilot needs beside the app (see engine/speech-model.js for the pack).
async function speechFiles() {
  const token = (process.env.HF_TOKEN_MODELS || '').trim();
  const auth = token ? { authorization: `Bearer ${token}` } : {};
  /* eslint-disable no-restricted-syntax, no-await-in-loop */
  for (const { dir, repo, revision, files } of PACKS) {
    // Nothing of another pack stays behind: the whole folder goes into the installer.
    const pack = path.join(RESOURCES, dir);
    const extra = fs.existsSync(pack) ? fs.readdirSync(pack).filter((f) => !files[f]) : [];
    if (extra.length) throw new Error(`${pack}: remove ${extra.join(', ')} (not in this pack)`);
    for (const [name, sum] of Object.entries(files)) {
      await download(repo, revision, name, sum, path.join(pack, name), auth);
    }
  }
  /* eslint-enable no-restricted-syntax, no-await-in-loop */
  await download(
    CLASSIFIER.repo,
    CLASSIFIER.revision,
    'yamnet.onnx',
    CLASSIFIER.sum,
    path.join(RESOURCES, 'yamnet.onnx'),
  );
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
  // package.json's build settings with this build's own name, and sidak beside the release's packs.
  const { build } = pkg;
  const config = {
    ...build,
    productName: name,
    appId: `org.khalisfoundation.sttm.pr${pr}`,
    extraMetadata: { ...build.extraMetadata, version, productName: name },
    directories: { ...build.directories, output: `builds/pr${pr}` },
    nsis: { ...build.nsis, artifactName: `SikhiToTheMaxSetup-${version}.\${ext}` },
    extraResources: [
      ...build.extraResources,
      { from: `build-resources/voice-follow/${SIDAK}`, to: `voice-follow/${SIDAK}` },
    ],
  };
  if (process.platform === 'darwin') config.mac = { ...build.mac, identity: null };
  const file = path.join(ROOT, 'builds', `pr${pr}.json`);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(config, null, 2));
  run(`npx electron-builder ${platform} --publish never --config "${file}"`);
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
