// Opens the real app and uses it as a sevadaar does (screen-checks.js says what is checked).
//
//   node test/ci/screens.js <folder with the Gurbani database> [<wav> <key.json>]
//
// Without a recording (a pull request from a fork cannot have one) the listening part is left out.
// Needs `npm run build` first. On Linux without a screen: xvfb-run -a node test/ci/screens.js ...
const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const WebSocket = require('ws');
const { checks, setUp, until } = require('./screen-checks');

const ROOT = path.resolve(__dirname, '../..');
const PORT = Number(process.env.CI_DEBUG_PORT || 9223);
const [database, wav, keyFile] = process.argv.slice(2).map((p) => path.resolve(p));
const key = keyFile && JSON.parse(fs.readFileSync(keyFile, 'utf8'));
// One window of the app, through its debug port.
async function attach(target, errors) {
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((ok, no) => {
    ws.onopen = ok;
    ws.onerror = no;
  });
  let id = 0;
  const waiting = new Map();
  ws.onmessage = ({ data }) => {
    const m = JSON.parse(data);
    if (waiting.has(m.id)) waiting.get(m.id)(m);
    waiting.delete(m.id);
    if (m.method === 'Runtime.exceptionThrown') {
      const d = m.params.exceptionDetails;
      errors.push(String((d.exception && d.exception.description) || d.text).slice(0, 300));
    }
  };
  const send = (method, params = {}) =>
    new Promise((ok) => {
      id += 1;
      waiting.set(id, ok);
      ws.send(JSON.stringify({ id, method, params }));
    });
  await send('Runtime.enable');
  // Runs fn(arg) in the window
  const run = async (fn, arg = null) => {
    const { result, error } = await send('Runtime.evaluate', {
      expression: `(${fn})(${JSON.stringify(arg)})`,
      awaitPromise: true,
      returnByValue: true,
    });
    if (error) throw new Error(error.message);
    if (result.exceptionDetails) {
      const e = result.exceptionDetails;
      throw new Error((e.exception && e.exception.description) || e.text);
    }
    return result.result.value;
  };
  run.send = send; // for real mouse clicks and key presses
  return run;
}

(async () => {
  // eslint-disable-next-line global-require
  const electron = require('electron');
  // The app gets a copy: what it writes (settings, logs of what it heard) must not reach the cache that
  // the database folder is kept in.
  const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'sttm-screens-'));
  fs.readdirSync(database)
    .filter((f) => /\.(realm|json)$/.test(f))
    .forEach((f) => fs.copyFileSync(path.join(database, f), path.join(userData, f)));
  const flags = [
    `--remote-debugging-port=${PORT}`,
    `--user-data-dir=${userData}`,
    '--use-fake-device-for-media-stream',
    '--use-fake-ui-for-media-stream',
    '--disable-audio-output',
    ...(process.platform === 'linux' ? ['--no-sandbox', '--disable-gpu'] : []),
  ];
  const child = spawn(electron, [ROOT, ...flags], {
    env: { ...process.env, ...(wav && { VF_DEMO_WAV: wav }) },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let log = '';
  const keep = (d) => {
    log = (log + d).slice(-6000);
  };
  child.stdout.on('data', keep);
  child.stderr.on('data', keep);
  let results = [];
  try {
    const page = (list, name) => list.find((t) => t.url.endsWith(name));
    const windows = await until('both windows of the app', 60, async () => {
      if (child.exitCode !== null) throw new Error(`the app closed (${child.exitCode})`);
      const list = await fetch(`http://127.0.0.1:${PORT}/json/list`)
        .then((r) => r.json())
        .catch(() => []);
      return page(list, 'index.html') && page(list, 'viewer.html') && list;
    });
    const errors = [];
    const app = await attach(page(windows, 'index.html'), errors);
    const viewer = await attach(page(windows, 'viewer.html'), errors);
    await until('the app to finish loading', 30, () =>
      app(() =>
        ['/common/store/GlobalState.js', '/navigator/utils/load-shabad.js'].every((end) =>
          Object.keys(require.cache).some((f) => f.endsWith(end)),
        ),
      ),
    );
    await until('the slide window to finish loading', 30, () =>
      viewer(() =>
        Object.keys(require.cache).some((f) => f.endsWith('/viewer/store/ViewerState.js')),
      ),
    );
    await app(setUp);
    results = await checks(app, viewer, errors, key);
  } catch (e) {
    console.error(e);
    console.error(log);
    results.push({ name: 'The app starts', ok: false, note: e.message });
  }
  const closed = new Promise((ok) => {
    child.once('exit', ok);
    setTimeout(ok, 5000);
  });
  child.kill();
  await closed;
  try {
    fs.rmSync(userData, { recursive: true, force: true, maxRetries: 3 });
  } catch (e) {
    console.log(`left behind: ${userData}`);
  }
  if (process.env.GITHUB_STEP_SUMMARY) {
    const cell = (s) => s.replace(/\|/g, '/');
    fs.appendFileSync(
      process.env.GITHUB_STEP_SUMMARY,
      [
        '### The app on screen',
        '',
        '| Check | Result |',
        '|---|---|',
        ...results.map((r) => `| ${r.name} | ${r.ok ? 'Pass' : '**Fail**'} ${cell(r.note)} |`),
        '',
        '',
      ].join('\n'),
    );
  }
  process.exit(results.length && results.every((r) => r.ok) ? 0 : 1);
})();
