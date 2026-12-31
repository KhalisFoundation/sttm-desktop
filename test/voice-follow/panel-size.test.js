// Khalis Autopilot's panel must keep its size while it runs. It has grown and shrunk with the
// words heard more than once (the row, the scrollbar, a "Changing to" card above the list), so
// this draws the real Navigator and the real VoiceFollow panel with the real stylesheet in a
// hidden Electron window, walks it through what happens in a program and measures it each time.
// Only layout is tested: no model, no database, and the text is filler, never Gurbani.
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');
const { before, describe, it } = require('node:test');
const electron = require('electron');
const sass = require('node-sass');

const SCSS = path.resolve(__dirname, '../../www/src/scss');
// The stylesheet as the app builds it, from the sources (a built bundle.css could be old), and
// the body classes and frame of www/index.html in the presenter view.
const page = () => `<!DOCTYPE html><html><head><meta charset="utf-8"><style>
${sass.renderSync({ file: path.join(SCSS, 'styles.scss'), includePaths: [SCSS] }).css}
</style></head><body class="home controller desktop presenter-view scale-viewer">
<div id="app-frame"><div id="navigator" class="noselect"></div></div></body></html>`;

const measure = (work) =>
  new Promise((resolve, reject) => {
    const env = { ...process.env };
    delete env.ELECTRON_RUN_AS_NODE;
    // CI's Linux machines do not allow Chromium's sandbox; the window only loads local files.
    const flags = process.platform === 'linux' ? ['--no-sandbox'] : [];
    const main = path.join(__dirname, 'panel-size-window.js');
    // A Linux machine with no screen (the pull request checks) gets one that is not there.
    const noScreen = process.platform === 'linux' && !env.DISPLAY && !env.WAYLAND_DISPLAY;
    const app = noScreen
      ? spawn('xvfb-run', ['-a', electron, ...flags, main, work], { env })
      : spawn(electron, [...flags, main, work], { env });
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
      const line = out.split(/\r?\n/).find((l) => l.startsWith('PANEL '));
      if (line) resolve(JSON.parse(line.slice(6)));
      else reject(new Error(`The hidden window gave no measurements.\n${out}\n${err}`));
    });
  });

describe('Khalis Autopilot panel keeps its size while running', () => {
  let sizes;
  before(async () => {
    const work = fs.mkdtempSync(path.join(os.tmpdir(), 'sttm-panel-size-'));
    try {
      fs.writeFileSync(path.join(work, 'panel.html'), page());
      sizes = await measure(work);
    } finally {
      fs.rmSync(work, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    }
  });

  // Every step must measure the same as the first; the message names the step that moved it.
  const same = (steps, what) => {
    assert.ok(steps.length > 1, 'nothing was measured');
    steps.forEach((s) =>
      assert.equal(s[what], steps[0][what], `${what} moved at "${s.step}" (window ${s.window})`),
    );
  };

  [1040, 1366, 1920].forEach((width) => {
    it(`${width}px window: the pane and the slide preview keep their width`, () => {
      const steps = sizes.filter((s) => s.window === width);
      same(steps, 'paneWidth');
      same(steps, 'previewWidth');
      same(steps, 'textWidth');
    });
    it(`${width}px window: no scrollbar comes and goes, the pane keeps its height`, () => {
      const steps = sizes.filter((s) => s.window === width);
      same(steps, 'scrollArea');
      same(steps, 'paneHeight');
      same(steps, 'bodyHeight');
    });
    it(`${width}px window: nothing pushes the list of Shabads down or up`, () => {
      const steps = sizes.filter((s) => s.window === width && s.following);
      same(steps, 'listTop');
      same(steps, 'headHeight');
    });
  });

  it('the steps really happened: rows, the Shabad being checked, long heard words', () => {
    const step = (name) => sizes.find((s) => s.step === name);
    assert.equal(step('no other Shabads').rows, 0);
    assert.equal(step('six Shabads').rows, 6);
    assert.equal(step('a change is being checked').changing, 1);
    assert.equal(step('the change is let go').changing, 0);
    assert.ok(step('long words heard').heard > step('nothing heard').heard);
  });
});
