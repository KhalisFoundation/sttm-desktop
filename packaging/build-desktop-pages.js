// Builds the Bani Controller and Sangat Sync pages into the app
// (www/desktop-pages), so phones can open them from this computer even if it
// never goes online.
//
// They are built from sttm-next's own code, at the commit pinned in
// packaging/desktop-pages.json: the same components the website uses, with no
// copy kept here. Each release carries the pages it was tested with. To take
// newer pages, move the pin to a newer sttm-next commit and test.
//
//   node packaging/build-desktop-pages.js [sttm-next checkout or git URL]
//
// sttm-next is checked out in .cache/sttm-next. Its packages install with
// `npm ci`, which needs NPM_TOKEN for the private @khalisfoundation packages
// (as in sttm-next's own CI). Given a local sttm-next checkout whose
// package-lock.json matches the pinned one, its node_modules are used instead.

const { execFileSync } = require('child_process');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const {
  readManifest,
} = require('../www/main/addons/bani-controller/utils/local-network/desktop-pages');
const pin = require('./desktop-pages.json');

const root = path.join(__dirname, '..');
const work = path.join(root, '.cache', 'sttm-next');
const out = path.join(root, 'www', 'desktop-pages');
const source = process.argv[2] || pin.repo;
const localSource = fs.existsSync(source) ? path.resolve(source) : null;

const run = (command, args, cwd = work) => execFileSync(command, args, { cwd, stdio: 'inherit' });
const git = (...args) => execFileSync('git', args, { cwd: work, encoding: 'utf8' }).trim();
const lockHash = (dir) => {
  const lock = path.join(dir, 'package-lock.json');
  return fs.existsSync(lock)
    ? crypto.createHash('sha256').update(fs.readFileSync(lock)).digest('hex')
    : null;
};

// 1. sttm-next at the pinned commit.
fs.mkdirSync(work, { recursive: true });
if (!fs.existsSync(path.join(work, '.git'))) run('git', ['init', '-q']);
let head = null;
try {
  head = git('rev-parse', 'HEAD');
} catch (error) {
  // A fresh checkout has no commit yet.
}
if (head !== pin.commit) {
  run('git', ['fetch', '-q', '--depth', '1', localSource || source, pin.commit]);
  run('git', ['checkout', '-q', '--force', '--detach', pin.commit]);
}

// 2. Its packages, installed again only when its package-lock.json changes.
const modules = path.join(work, 'node_modules');
const installed = path.join(work, '.cache-installed-lock');
const wanted = lockHash(work);
const localModules = localSource && path.join(localSource, 'node_modules');
if (localModules && fs.existsSync(localModules) && lockHash(localSource) === wanted) {
  fs.rmSync(modules, { recursive: true, force: true });
  fs.symlinkSync(localModules, modules, 'dir');
  fs.rmSync(installed, { force: true });
} else if (
  fs.lstatSync(modules, { throwIfNoEntry: false })?.isSymbolicLink() ||
  !fs.existsSync(installed) ||
  fs.readFileSync(installed, 'utf8') !== wanted
) {
  fs.rmSync(modules, { recursive: true, force: true });
  run('npm', ['ci', '--no-audit', '--no-fund']);
  fs.writeFileSync(installed, wanted);
}

// 3. The pages, into the app.
run(process.execPath, [path.join('scripts', 'build-desktop-pages.mjs')]);
const built = path.join(work, 'desktop-pages');
const manifest = readManifest(built);
if (!manifest) {
  console.error(
    `sttm-next ${pin.commit.slice(0, 8)} didn't build the pages (no usable manifest.json).`,
  );
  process.exit(1);
}
fs.rmSync(out, { recursive: true, force: true });
fs.cpSync(built, out, { recursive: true });
console.log(
  `Controller pages ${manifest.version} built from sttm-next ${pin.commit.slice(0, 8)} into www/desktop-pages`,
);
