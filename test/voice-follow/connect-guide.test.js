// The connection guide, opened from the microphone warning and answered with real clicks, in real
// React in a hidden Electron window (connect-guide-window.js). The microphones are pretend ones.
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');
const { before, describe, it } = require('node:test');
const electron = require('electron');

const walk = (work) =>
  new Promise((resolve, reject) => {
    const env = { ...process.env };
    delete env.ELECTRON_RUN_AS_NODE;
    // CI's Linux machines do not allow Chromium's sandbox; the window only loads local files.
    const flags = process.platform === 'linux' ? ['--no-sandbox'] : [];
    const args = [...flags, path.join(__dirname, 'connect-guide-window.js'), work];
    // A Linux machine with no screen (the pull request checks) gets one that is not there.
    const noScreen = process.platform === 'linux' && !env.DISPLAY && !env.WAYLAND_DISPLAY;
    const app = noScreen
      ? spawn('xvfb-run', ['-a', electron, ...args], { env })
      : spawn(electron, args, { env });
    let out = '';
    let err = '';
    app.stdout.on('data', (d) => {
      out += d;
    });
    app.stderr.on('data', (d) => {
      err += d;
    });
    app.on('error', reject);
    app.on('close', () => {
      const line = out.split(/\r?\n/).find((l) => l.startsWith('GUIDE '));
      if (line) resolve(JSON.parse(line.slice(6)));
      else reject(new Error(`The hidden window gave no answer.\n${out}\n${err}`));
    });
  });

describe('Khalis Autopilot connection guide', () => {
  let seen;
  before(async () => {
    const work = fs.mkdtempSync(path.join(os.tmpdir(), 'sttm-connect-guide-'));
    try {
      fs.writeFileSync(path.join(work, 'guide.html'), '<!DOCTYPE html><div id="root"></div>');
      seen = await walk(work);
    } finally {
      fs.rmSync(work, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    }
  });

  it('offers a phone only where the app can use one', () => {
    assert.deepEqual(seen.otherOptions, { withoutPhone: 3, withPhone: 4 });
  });

  it('the last screen can go back when the input is not known to be the mixer', () => {
    assert.deepEqual(seen.backFromEnd, { end: 'DONE_OTHER_TITLE', after: 'CHECK_TITLE' });
  });

  it('picks the mixer, and closing before the sound is confirmed puts the microphone back', () => {
    assert.deepEqual(seen.closedEarly, { during: 'mixer', after: 'laptop' });
  });

  it('keeps the mixer when the guide is closed after the sound was confirmed', () => {
    assert.deepEqual(seen.closedAtEnd, { end: 'DONE_TITLE', after: 'mixer' });
  });

  it('"Keep the laptop mic" gives the laptop microphone back, even after the last screen', () => {
    assert.deepEqual(seen.keptLaptop, { end: 'DONE_TITLE', after: 'laptop', open: false });
  });

  it('the warning goes only with the input, and the guide stays open when it does', () => {
    assert.deepEqual(seen.warning, {
      mixerPicked: false,
      guideOpen: true,
      laptopBack: true,
      keptLaptop: true,
      later: true,
      buttons: 1, // "How to connect", and nothing to close it
    });
  });
});
