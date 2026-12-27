// Opens the real app and checks what the sangat's screen shows as a sevadaar uses it, then lets Voice
// Autopilot listen to a recording for a while. Looks at IDs, counts and settings, never at the text.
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

const ROOT = path.resolve(__dirname, '../..');
const PORT = Number(process.env.CI_DEBUG_PORT || 9223);
const LISTEN_S = 45;
const [database, wav, keyFile] = process.argv.slice(2).map((p) => path.resolve(p));
const key = keyFile && JSON.parse(fs.readFileSync(keyFile, 'utf8'));
const sleep = (ms) =>
  new Promise((ok) => {
    setTimeout(ok, ms);
  });

// Already there before these checks, and harmless: a request that gets a web page instead of JSON.
const KNOWN_ERRORS = [/is not valid JSON/];

async function until(what, seconds, check) {
  const end = Date.now() + seconds * 1000;
  let last;
  do {
    // eslint-disable-next-line no-await-in-loop
    last = await check();
    if (last) return last;
    // eslint-disable-next-line no-await-in-loop
    await sleep(200);
  } while (Date.now() < end);
  throw new Error(`not within ${seconds} s: ${what}`);
}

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
  return async (fn, arg = null) => {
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
}

/* The functions below run inside the app's windows. */
/* eslint-disable no-underscore-dangle */
const setUp = () => {
  const loaded = (end) => require.cache[Object.keys(require.cache).find((f) => f.endsWith(end))];
  window.__store = loaded('/common/store/GlobalState.js').exports.default;
  window.__loadShabad = loaded('/navigator/utils/load-shabad.js').exports.loadShabad;
  const settings = window.__store.getActions().userSettings;
  settings.setStatistics(false);
  settings.setAkhandpatt(false);
  settings.setDisplayNextLine(true);
};
const openShabad = async (shabadId) => {
  const ids = (await window.__loadShabad(shabadId)).map((row) => row.ID);
  const nav = window.__store.getActions().navigator;
  const { pane1 } = window.__store.getState().navigator;
  nav.setPane1({
    ...pane1,
    activeShabad: shabadId,
    activeVerse: ids[0],
    baniType: 'shabad',
    versesRead: [ids[0]],
  });
  nav.setVersesRead([ids[0]]);
  nav.setIsSundarGutkaBani(false);
  nav.setIsCeremonyBani(false);
  nav.setActiveShabadId(shabadId);
  nav.setInitialVerseId(ids[0]);
  nav.setActiveVerseId(ids[0]);
  return ids;
};
const act = ([group, name, value]) => window.__store.getActions()[group][name](value);
const setting = (name) => window.__store.getState().userSettings[name];
const onScreen = () => {
  const n = window.__store.getState().navigator;
  return {
    shabad: n.activeShabadId,
    verse: n.activeVerseId,
    waheguru: !!n.isMiscSlide,
    overview: !!n.shabadOverview,
  };
};
const slide = () => {
  const count = (css) => document.querySelectorAll(css).length;
  const gurbani = document.querySelector('.slide-gurbani');
  const file = Object.keys(require.cache).find((f) => f.endsWith('/viewer/store/ViewerState.js'));
  const state = require.cache[file].exports.default.getState();
  return {
    shabad: state.navigator.activeShabadId,
    verse: state.navigator.activeVerseId,
    fontSize: state.userSettings.gurbaniFontSize,
    slides: count('.verse-slide'),
    drawn: !!gurbani && gurbani.innerText.trim().length > 0,
    nextLine: count('.slide-next-line'),
    overview: count('.shabad-overview'),
    scrollMode: count('.akhandpatt-view'),
  };
};
const click = (css) => {
  const el = document.querySelector(css);
  if (el) el.click();
  return !!el;
};
const openAutopilotTab = () => {
  const later = document.querySelector('.vf-intro-later');
  if (later) later.click();
  const tab = [...document.querySelectorAll('.search-pane-tab')].find((el) =>
    /Voice Autopilot/.test(el.innerText),
  );
  if (tab) tab.click();
  return !!tab;
};
/* eslint-enable no-underscore-dangle */

/* eslint-disable no-console */
async function checks(app, viewer, errors) {
  const results = [];
  const check = async (name, fn) => {
    const t = Date.now();
    try {
      const note = await fn();
      results.push({ name, ok: true, note: note || '' });
    } catch (e) {
      results.push({ name, ok: false, note: e.message.split('\n')[0] });
    }
    const r = results[results.length - 1];
    console.log(
      `${r.ok ? 'ok  ' : 'FAIL'} ${name} (${((Date.now() - t) / 1000).toFixed(1)} s) ${r.note}`,
    );
  };
  const viewerShows = (what, test) => until(what, 8, async () => test(await viewer(slide)));

  await check('The app opens with its styles', async () => {
    await until('styles', 5, () =>
      app(() => !/^"?Times/.test(getComputedStyle(document.body).fontFamily)),
    );
    const broken = await app(() => /something went wrong/i.test(document.body.innerText));
    if (broken) throw new Error('the error page is showing');
  });

  let ids = [];
  await check('A Shabad opens on the slide', async () => {
    ids = await app(openShabad, 1000);
    if (ids.length < 5) throw new Error(`${ids.length} pangtis from the database`);
    await viewerShows('its first pangti', (s) => s.verse === ids[0] && s.drawn);
  });

  await check('The slide follows to another pangti', async () => {
    await app(act, ['navigator', 'setActiveVerseId', ids[3]]);
    await viewerShows('the 4th pangti', (s) => s.verse === ids[3] && s.drawn);
  });

  await check('Next Line can be turned off and on', async () => {
    await viewerShows('the next line', (s) => s.nextLine > 0);
    await app(act, ['userSettings', 'setDisplayNextLine', false]);
    await viewerShows('no next line', (s) => s.nextLine === 0);
    await app(act, ['userSettings', 'setDisplayNextLine', true]);
    await viewerShows('the next line again', (s) => s.nextLine > 0);
  });

  await check('Scroll mode: the Shabad as a list, following, and back', async () => {
    await app(act, ['userSettings', 'setAkhandpatt', true]);
    await viewerShows('the list', (s) => s.scrollMode > 0 && s.slides > 1);
    await app(act, ['navigator', 'setActiveVerseId', ids[4]]);
    await viewerShows('the 5th pangti in it', (s) => s.verse === ids[4]);
    if (!(await app(setting, 'displayNextLine'))) throw new Error('it turned Next Line off');
    await app(act, ['userSettings', 'setAkhandpatt', false]);
    await viewerShows('one pangti again', (s) => s.scrollMode === 0 && s.drawn);
  });

  await check('Shabad overview comes up and goes away', async () => {
    const at = { shabadId: 1000, verseId: ids[0] };
    await app(act, ['navigator', 'setShabadOverview', at]);
    await viewerShows('the overview', (s) => s.overview > 0);
    await app(act, ['navigator', 'setShabadOverview', null]);
    await viewerShows('the pangti again', (s) => s.overview === 0 && s.drawn);
  });

  await check('A new font size reaches the slide', async () => {
    const size = await app(setting, 'gurbaniFontSize');
    await app(act, ['userSettings', 'setGurbaniFontSize', size + 1]);
    await viewerShows('the new size', (s) => s.fontSize === size + 1);
    await app(act, ['userSettings', 'setGurbaniFontSize', size]);
  });

  await check('A second Shabad takes over the slide', async () => {
    const next = await app(openShabad, 2000);
    await viewerShows(
      'its first pangti',
      (s) => s.shabad === 2000 && s.verse === next[0] && s.drawn,
    );
  });

  if (key) {
    await check(`Voice Autopilot finds the Shabad within ${LISTEN_S} s of listening`, async () => {
      if (!(await app(openAutopilotTab))) throw new Error('no Voice Autopilot tab');
      await until('the start button', 10, () => app(click, '.vf-ap-mic'));
      // the overview is up: Autopilot has to take it down when it moves
      await app(act, ['navigator', 'setShabadOverview', { shabadId: 2000, verseId: null }]);
      const wanted = key.shabads[0].ids.map(String);
      const t = Date.now();
      const s = await until('the right Shabad on screen', LISTEN_S, async () => {
        const now = await app(onScreen);
        return wanted.includes(String(now.shabad)) && !now.waheguru && now;
      });
      const took = Math.round((Date.now() - t) / 1000);
      await viewerShows('that Shabad', (v) => String(v.shabad) === String(s.shabad) && v.drawn);
      if ((await app(onScreen)).overview) throw new Error('the Shabad overview stayed up');
      return `found in ${took} s`;
    });

    await check('Voice Autopilot stops', async () => {
      if (!(await app(click, '.vf2-stop'))) throw new Error('no stop button');
      await until('the start button again', 10, () =>
        app(() => !!document.querySelector('.vf-ap-mic')),
      );
    });
  }

  await check('No new errors in either window', async () => {
    const fresh = [...new Set(errors)].filter((e) => !KNOWN_ERRORS.some((k) => k.test(e)));
    if (fresh.length) throw new Error(fresh.join(' | ').replace(/\s+/g, ' ').slice(0, 600));
  });
  return results;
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
    results = await checks(app, viewer, errors);
  } catch (e) {
    console.error(e);
    console.error(log);
    results.push({ name: 'The app starts', ok: false, note: e.message });
  }
  child.kill();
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
