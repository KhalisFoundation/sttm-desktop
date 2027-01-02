// Runs after `npm run build` (the package.json postbuild script): puts the Azure upload SAS
// from the VF_UPLOAD_SAS environment variable into the compiled shadow config, so the SAS is
// never in the source tree. Without the variable the build still succeeds and the app simply
// does not upload (a plain dev build); set VF_REQUIRE_UPLOAD_SAS=1 to make a missing SAS fail
// the build instead, which the tester-installer workflow does.
// The variables come from the environment or from the checkout's .env (gitignored), as in
// update-packagejson.js, so a local build bakes them in like the CI build does.
const fs = require('fs');
const path = require('path');
const dotenv = require('dotenv');

dotenv.config({ path: path.join(__dirname, '..', '.env') });

const file = path.join(
  __dirname,
  '..',
  'www',
  'js',
  'addons',
  'voice-follow',
  'shadow',
  'config.js',
);
const PLACEHOLDER = '__VF_UPLOAD_SAS__';
const sas = (process.env.VF_UPLOAD_SAS || '').trim();

if (!fs.existsSync(file)) {
  console.log(`inject-upload-sas: ${file} not found (no shadow build in this tree), skipping`);
  process.exit(0);
}
let src = fs.readFileSync(file, 'utf8');
// Stamp the exact build commit so every uploaded session says which release made it.
// Independent of the SAS: done even for dev builds.
if (src.includes('__VF_BUILD_COMMIT__')) {
  let commit = (process.env.GITHUB_SHA || '').trim();
  if (!commit) {
    try {
      commit = require('child_process')
        .execSync('git rev-parse HEAD', { cwd: path.join(__dirname, '..'), stdio: ['ignore', 'pipe', 'ignore'] })
        .toString()
        .trim();
    } catch (e) {
      commit = '';
    }
  }
  if (/^[0-9a-f]{7,40}$/.test(commit)) {
    src = src.replace('__VF_BUILD_COMMIT__', commit.slice(0, 12));
    fs.writeFileSync(file, src);
    console.log(`inject-upload-sas: build commit ${commit.slice(0, 12)} stamped`);
  }
}
// The Hugging Face write token for the second copy, independent of the Azure SAS: either can be
// baked in without the other.
const hf = (process.env.VF_HF_TOKEN || '').trim();
if (hf && !/['\\\n\r]/.test(hf) && src.includes('__VF_HF_TOKEN__')) {
  src = src.replace('__VF_HF_TOKEN__', hf);
  fs.writeFileSync(file, src);
  console.log('inject-upload-sas: Hugging Face token injected');
}
// The account the recordings go to, when it is not Khalis's. The token must be able to write there.
const namespace = (process.env.VF_HF_NAMESPACE || '').trim();
if (namespace) {
  const theirs = "HF_NAMESPACE = 'khalisfoundation'";
  if (!hf || !/^[\w.-]+$/.test(namespace) || !src.includes(theirs)) {
    console.error('inject-upload-sas: VF_HF_NAMESPACE needs VF_HF_TOKEN and a valid account name');
    process.exit(4);
  }
  src = src.replace(theirs, `HF_NAMESPACE = '${namespace}'`);
  fs.writeFileSync(file, src);
  console.log(`inject-upload-sas: recordings go to ${namespace} on Hugging Face`);
}
if (!sas) {
  if (process.env.VF_REQUIRE_UPLOAD_SAS === '1') {
    console.error('inject-upload-sas: VF_UPLOAD_SAS is not set and VF_REQUIRE_UPLOAD_SAS=1');
    process.exit(1);
  }
  console.log(
    'inject-upload-sas: VF_UPLOAD_SAS not set; this build will not upload sessions to Azure',
  );
  process.exit(0);
}
if (!src.includes(PLACEHOLDER)) {
  if (src.includes(sas)) {
    console.log('inject-upload-sas: already injected');
    process.exit(0);
  }
  console.error('inject-upload-sas: placeholder not found in the compiled config');
  process.exit(2);
}
if (/['\\\n\r]/.test(sas)) {
  console.error('inject-upload-sas: the SAS contains characters that cannot be injected');
  process.exit(3);
}
const out = src.replace(PLACEHOLDER, sas);
fs.writeFileSync(file, out);
console.log('inject-upload-sas: upload SAS injected');
