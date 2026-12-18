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
// Karan's model ships inside the installer, as in the release workflows (latest on the Hub).
const KARAN_MODEL =
  'https://huggingface.co/karansea/indicconformer-stt-pa-ctc-shabad-preview/resolve/main/model.int8.onnx?download=true';
const KARAN_MODEL_FILE = path.join(ROOT, 'build-resources', 'voice-follow', 'model.int8.onnx');

const run = (cmd) => execSync(cmd, { cwd: ROOT, stdio: 'inherit' });
const out = (cmd) => execSync(cmd, { cwd: ROOT }).toString().trim();

const get = (url, headers = {}) =>
  new Promise((resolve, reject) => {
    https
      .get(url, { headers: { 'user-agent': 'sttm-pr-build', ...headers } }, (res) => {
        if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
          res.resume();
          resolve(get(new URL(res.headers.location, url).toString(), headers));
          return;
        }
        if (res.statusCode !== 200) {
          res.resume();
          reject(new Error(`GET ${url}: HTTP ${res.statusCode}`));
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

const download = async (url, file) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const part = `${file}.part`;
  const res = await get(url);
  await new Promise((resolve, reject) => {
    const w = fs.createWriteStream(part);
    res.pipe(w);
    w.on('finish', resolve);
    w.on('error', reject);
  });
  fs.renameSync(part, file);
};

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
  if (!fs.existsSync(KARAN_MODEL_FILE)) {
    console.log('Downloading the speech model bundled into the installer (about 190 MB)...');
    await download(KARAN_MODEL, KARAN_MODEL_FILE);
  }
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
