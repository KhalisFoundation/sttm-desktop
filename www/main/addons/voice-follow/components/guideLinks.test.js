// Unit tests for guideLinks.js — run with: node --test www/main/addons/voice-follow/components/
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const {
  guidePath,
  openGuide,
  openGuideAt,
  GUIDE_FILE,
  GUIDE_URL,
  SOUND_GUIDE_PAGE,
  WHATSAPP_URL,
} = require('./guideLinks');

describe('Voice Autopilot help links', () => {
  it('finds the guide from the compiled panel folder', () => {
    const from = path.join('/x', 'www', 'js', 'addons', 'voice-follow', 'components');
    assert.equal(guidePath(from), path.join('/x', 'www', 'assets', 'docs', GUIDE_FILE));
  });

  it('opens the unpacked copy in an installed app', () => {
    const from = path.join(
      '/Apps/STTM.app/Contents/Resources/app.asar',
      'www/js/addons/voice-follow/components',
    );
    assert.equal(
      guidePath(from),
      path.join('/Apps/STTM.app/Contents/Resources/app.asar.unpacked/www/assets/docs', GUIDE_FILE),
    );
  });

  it('ships the guide and unpacks it', () => {
    const root = path.join(__dirname, '..', '..', '..', '..', '..');
    assert.ok(fs.existsSync(path.join(root, 'www', 'assets', 'docs', GUIDE_FILE)));
    const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
    assert.ok(pkg.build.asarUnpack.includes('www/assets/docs/**/*'));
    // The Apple Silicon Mac build has its own config; it must unpack the guide too.
    const macArm = fs.readFileSync(
      path.join(root, 'packaging', 'electron-builder.macArm.yml'),
      'utf8',
    );
    const unpack = macArm.slice(macArm.indexOf('asarUnpack:'), macArm.indexOf('npmRebuild:'));
    assert.ok(unpack.includes('- www/assets/docs/**/*'));
  });

  // A stand-in app folder: <tmp>/<root>/www/assets/docs/<guide> and the compiled panel folder.
  const fakeApp = (rootName, withGuide) => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'vf-guide-'));
    const www = path.join(tmp, rootName, 'www');
    const from = path.join(www, 'js', 'addons', 'voice-follow', 'components');
    fs.mkdirSync(from, { recursive: true });
    if (withGuide) {
      fs.mkdirSync(path.join(www, 'assets', 'docs'), { recursive: true });
      fs.writeFileSync(path.join(www, 'assets', 'docs', GUIDE_FILE), '%PDF');
    }
    const downloads = path.join(tmp, 'Downloads');
    fs.mkdirSync(downloads);
    return { from, downloads };
  };
  const fakeShell = (openError = '') => {
    const calls = [];
    return {
      calls,
      openPath: async (p) => calls.push(['path', p]) && openError,
      openExternal: async (u) => calls.push(['url', u]),
    };
  };

  it('opens the shipped guide when it is on disk', async () => {
    const { from, downloads } = fakeApp('app', true);
    const shell = fakeShell();
    assert.equal(await openGuide(shell, from, downloads), guidePath(from));
    assert.deepEqual(shell.calls, [['path', guidePath(from)]]);
  });

  it('copies the guide to Downloads when a build did not unpack it', async () => {
    const { from, downloads } = fakeApp('app.asar', true);
    const shell = fakeShell();
    const copy = path.join(downloads, GUIDE_FILE);
    assert.equal(await openGuide(shell, from, downloads), copy);
    assert.ok(fs.existsSync(copy));
    assert.deepEqual(shell.calls, [['path', copy]]);
  });

  it('opens the online copy when the guide is missing or will not open', async () => {
    const missing = fakeApp('app', false);
    const shell = fakeShell();
    assert.equal(await openGuide(shell, missing.from, missing.downloads), GUIDE_URL);
    assert.deepEqual(shell.calls, [['url', GUIDE_URL]]);

    const present = fakeApp('app', true);
    const failing = fakeShell('no PDF viewer');
    assert.equal(await openGuide(failing, present.from, present.downloads), GUIDE_URL);
    assert.deepEqual(failing.calls.pop(), ['url', GUIDE_URL]);
  });

  it('links to a WhatsApp group invite', () => {
    assert.match(WHATSAPP_URL, /^https:\/\/chat\.whatsapp\.com\/[A-Za-z0-9]+$/);
  });

  it('opens the Sound Guide at its own page in an app window', async () => {
    const opened = [];
    const from = path.join(
      __dirname,
      '..',
      '..',
      '..',
      '..',
      'js',
      'addons',
      'voice-follow',
      'components',
    );
    const shell = { openPath: async () => assert.fail('system viewer not needed') };
    const url = await openGuideAt(SOUND_GUIDE_PAGE, async (u) => opened.push(u), shell, from);
    assert.deepEqual(opened, [url]);
    assert.match(url, /^file:.*voice-autopilot-guide\.pdf#page=4$/);
  });

  it('opens the whole guide the usual way when the app window fails', async () => {
    const from = path.join(
      __dirname,
      '..',
      '..',
      '..',
      '..',
      'js',
      'addons',
      'voice-follow',
      'components',
    );
    const paths = [];
    const shell = {
      openPath: async (p) => {
        paths.push(p);
        return '';
      },
    };
    const failing = async () => {
      throw new Error('no window');
    };
    const target = await openGuideAt(SOUND_GUIDE_PAGE, failing, shell, from);
    assert.deepEqual(paths, [target]);
    assert.ok(target.endsWith(GUIDE_FILE));
  });
});
