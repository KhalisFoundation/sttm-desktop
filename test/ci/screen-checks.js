// What screens.js checks: the features a sevadaar uses in a diwan, used with real mouse clicks and key
// presses, and what the slide window really draws after each. Then Voice Autopilot listens to a
// recording. Looks at IDs, counts, positions and settings, never at the text of Gurbani.

const LISTEN_S = 45;
const SHABAD = 1000;
const NEXT_SHABAD = 2300;
const ANG = 5;

const sleep = (ms) =>
  new Promise((ok) => {
    setTimeout(ok, ms);
  });

// Already there before these checks, and harmless: a request that gets a web page instead of JSON, and
// a Chromecast search that meets a device without a name on the network.
const KNOWN_ERRORS = [/is not valid JSON/, /_normalizeService/];

async function until(what, seconds, check) {
  const end = Date.now() + seconds * 1000;
  let last;
  do {
    // eslint-disable-next-line no-await-in-loop
    last = await check();
    if (last) return last;
    // eslint-disable-next-line no-await-in-loop
    await sleep(100);
  } while (Date.now() < end);
  throw new Error(`not within ${seconds} s: ${what}`);
}

/* The functions below run inside the app's windows. */
/* eslint-disable no-underscore-dangle */
const searchType = () => {
  const list = document.querySelector('.search-select select');
  const picked = list || document.querySelector('.search-type-checkbox:checked');
  return {
    list: !!list,
    shown: picked && Number(picked.value),
    used: window.__store.getState().navigator.currentSearchType,
  };
};
const pickSearchType = (value) => {
  const list = document.querySelector('.search-select select');
  list.value = value;
  list.dispatchEvent(new Event('change', { bubbles: true }));
};
const setUp = () => {
  const loaded = (end) => require.cache[Object.keys(require.cache).find((f) => f.endsWith(end))];
  window.__store = loaded('/common/store/GlobalState.js').exports.default;
  window.__loadShabad = loaded('/navigator/utils/load-shabad.js').exports.loadShabad;
  const settings = window.__store.getActions().userSettings;
  settings.setStatistics(false);
  settings.setAkhandpatt(false);
  settings.setDisplayNextLine(true);
};
const shabadRows = async (id) => (await window.__loadShabad(id)).map((row) => row.ID);
// What a sevadaar types to find this Shabad's first pangti
const searchLetters = async (id) =>
  require('anvaad-js') // eslint-disable-line global-require
    .mainLetters((await window.__loadShabad(id))[0].Gurmukhi)
    .split(' ')
    .map((word) => word[0])
    .join('');
const act = ([group, name, value]) => window.__store.getActions()[group][name](value);
const appState = () => {
  const { navigator: n, userSettings: s } = window.__store.getState();
  return {
    shabad: n.activeShabadId,
    verse: n.activeVerseId,
    bani: n.isSundarGutkaBani ? n.sundarGutkaBaniId : null,
    ceremony: n.isCeremonyBani ? n.ceremonyId : null,
    slideUp: !!n.isMiscSlide,
    overview: !!n.shabadOverview,
    found: (n.searchData || []).map((v) => ({ ang: v.PageNo, shabad: v.Shabads[0].ShabadID })),
    nextLine: s.displayNextLine,
    fontSize: s.gurbaniFontSize,
    workspace: s.currentWorkspace,
    autoOpen: s.autopilotAutoOpen,
    pauseSlide: s.autopilotPauseSlide,
  };
};
const count = (css) => document.querySelectorAll(css).length;
// The middle of the nth element on screen that matches (and holds this label)
const place = async ({ css, label, nth = 0 }) => {
  const el = [...document.querySelectorAll(css)].filter(
    (e) => e.getClientRects().length && (!label || e.textContent.trim() === label),
  )[nth];
  if (!el) return null;
  el.scrollIntoView({ block: 'center', behavior: 'instant' });
  await new Promise(requestAnimationFrame);
  const r = el.getBoundingClientRect();
  const x = r.left + r.width / 2;
  const y = r.top + r.height / 2;
  const top = document.elementFromPoint(x, y);
  const covered = !top || !(el.contains(top) || top.contains(el));
  return { x, y, covered: covered && String((top && top.className) || 'nothing') };
};
const slide = () => {
  const all = (css) => [...document.querySelectorAll(css)];
  const deck = document.querySelector('.shabad-deck');
  const rows = all('[data-verseid]').map((el) => Number(el.dataset.verseid));
  const list = !!document.querySelector('.akhandpatt-view');
  const line = document.querySelector(list ? '.active-viewer-verse' : '.slide-gurbani');
  const r = line && line.getBoundingClientRect();
  const notice = document.querySelector('.slide-announcement');
  return {
    rows,
    list,
    verse: line
      ? Number((line.closest('[data-verseid]') || { dataset: {} }).dataset.verseid)
      : null,
    // the pangti is drawn, all of it inside the window
    seen:
      !!line &&
      line.innerText.trim().length > 0 &&
      r.height > 0 &&
      r.top >= -1 &&
      r.bottom <= window.innerHeight + 1,
    top: r ? r.top / window.innerHeight : null,
    middle: r ? (r.top + r.height / 2) / window.innerHeight : null,
    size: line
      ? parseFloat(
          getComputedStyle(line.querySelector('.padchhed span, .larivaar span') || line).fontSize,
        )
      : 0,
    nextLine: all('.slide-next-line').length,
    translations: all('.slide-translation').length,
    larivaar: all('.slide-gurbani .larivaar').length,
    left: all('.slide-left-align').length > 0,
    overview: all('.shabad-overview').length,
    notice: notice && notice.innerText.trim(),
    theme: deck && [...deck.classList].find((c) => c.startsWith('theme-')),
  };
};
// Every place the list was at, until it has moved and come to rest. A busy computer can take a while
// to start, so it gets 5 s for that.
const watchList = () =>
  new Promise((ok) => {
    let box = document.querySelector('.active-viewer-verse');
    const scrolls = (el) =>
      el.scrollHeight > el.clientHeight + 1 && getComputedStyle(el).overflowY !== 'visible';
    while (box && box !== document.body && !scrolls(box)) box = box.parentElement;
    if (!box || box === document.body) box = document.scrollingElement;
    const at = [box.scrollTop];
    const start = performance.now();
    let last = start;
    window.__watching = true;
    const look = () => {
      const now = performance.now();
      if (box.scrollTop !== at[at.length - 1]) {
        at.push(box.scrollTop);
        last = now;
      }
      if (at.length > 1 ? now - last < 400 : now - start < 5000) setTimeout(look, 16);
      else {
        window.__watching = false;
        ok(at);
      }
    };
    look();
  });
const isWatched = () => window.__watching;
const openAutopilotTab = () => {
  const tab = [...document.querySelectorAll('.search-pane-tab')].find((el) =>
    /Voice Autopilot/.test(el.innerText),
  );
  if (tab) tab.click();
  return !!tab;
};
// Which stop of the "Next pangti speed" slider the Paath follower is using now
const speedInUse = () => {
  const file = Object.keys(require.cache).find((f) => f.endsWith('/engine/follower2.js'));
  const { EARLY_STOPS, earlyChange, earlyWaiting } = require.cache[file].exports;
  return EARLY_STOPS.findIndex((s) => s.words === earlyChange() && s.wait === earlyWaiting());
};
// The speech model that hears now, and how many windows it answered since this was asked last.
const speechNow = () => {
  const loaded = (end) =>
    require.cache[Object.keys(require.cache).find((f) => f.endsWith(end))].exports;
  const model = loaded('/engine/model-choice.js').loaded();
  const perf = loaded('/voice-follow/engine/index.js').perfStats();
  return { mode: model && (model.stream ? 'stream' : 'full'), windows: perf ? perf.windows : 0 };
};
const overlayPort = () =>
  // eslint-disable-next-line global-require
  require('@electron/remote').getGlobal('overlayPort');
/* eslint-enable no-underscore-dangle */

const KEYS = { ArrowRight: 39, ArrowLeft: 37, Space: 32, Enter: 13, Escape: 27, Digit1: 49 };

/* eslint-disable no-console */
async function checks(app, viewer, errors, key) {
  const results = [];
  const check = async (name, fn) => {
    const t = Date.now();
    try {
      results.push({ name, ok: true, note: (await fn()) || '' });
    } catch (e) {
      results.push({ name, ok: false, note: e.message.split('\n')[0] });
    }
    const r = results[results.length - 1];
    console.log(
      `${r.ok ? 'ok  ' : 'FAIL'} ${name} (${((Date.now() - t) / 1000).toFixed(1)} s) ${r.note}`,
    );
  };
  const viewerShows = (what, test) =>
    until(what, 6, async () => {
      const s = await viewer(slide);
      return test(s) && s;
    });
  const appHas = (what, test) => until(what, 6, async () => test(await app(appState)));

  const click = async (css, { label, nth } = {}) => {
    const name = `${label || css}${nth ? ` (${nth + 1})` : ''}`;
    let covered = '';
    const at = await until(`${name} to click`, 5, async () => {
      const p = await app(place, { css, label, nth });
      covered = p && p.covered ? `, it is under: ${p.covered}` : '';
      return p && !p.covered && p;
    }).catch((e) => {
      throw new Error(e.message + covered);
    });
    const mouse = (type) =>
      app.send('Input.dispatchMouseEvent', {
        type,
        x: at.x,
        y: at.y,
        button: 'left',
        clickCount: 1,
      });
    await mouse('mousePressed');
    await mouse('mouseReleased');
  };
  const press = async (code, modifiers = 0) => {
    const k = {
      code,
      key: code === 'Space' ? ' ' : code.replace('Digit', ''),
      windowsVirtualKeyCode: KEYS[code],
      modifiers,
    };
    await app.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', ...k });
    await app.send('Input.dispatchKeyEvent', { type: 'keyUp', ...k });
  };
  const type = async (css, text) => {
    await click(css);
    await app((c) => document.querySelector(c).select(), css);
    await app.send('Input.insertText', { text });
  };
  const toggle = (setting) => click(`#${setting}-switch + label`);
  const inSettings = async (fn) => {
    await click('#tool-settings');
    await fn();
    await click('#tool-settings');
    await until('Settings to close', 5, () =>
      app(() => !document.querySelector('.settings-nav, .settings-container')),
    );
  };

  await app.send('Emulation.setFocusEmulationEnabled', { enabled: true });
  await viewer.send('Emulation.setFocusEmulationEnabled', { enabled: true });
  const [width, height] = (process.env.CI_WINDOW || '').split('x').map(Number);
  if (height) {
    const size = { width, height, deviceScaleFactor: 1, mobile: false };
    await app.send('Emulation.setDeviceMetricsOverride', size);
  }
  const ids = await app(shabadRows, SHABAD);
  const nextIds = await app(shabadRows, NEXT_SHABAD);

  await check('The app opens with its styles', async () => {
    await until('styles', 5, () =>
      app(() => !/^"?Times/.test(getComputedStyle(document.body).fontFamily)),
    );
    const broken = await app(() => /something went wrong/i.test(document.body.innerText));
    if (broken) throw new Error('the error page is showing');
    if (ids.length < 9) throw new Error(`${ids.length} pangtis from the database`);
  });

  await check('First launch: the recording notice and the Autopilot intro close', async () => {
    await click('.shadow-consent-off');
    await until('the notice to go', 5, async () => !(await app(count, '.shadow-consent')));
    await click('.vf-intro-later');
    await until('the intro to go', 5, async () => !(await app(count, '.vf-intro')));
    if (!(await app(count, '.input-box'))) throw new Error('"Not now" opened Voice Autopilot');
  });

  await check('Search by Ang', async () => {
    await type('.input-box', String(ANG));
    await appHas('that Ang', (s) => s.found.length > 5 && s.found.every((v) => v.ang === ANG));
    await click('.search-list', { nth: 1 });
    await viewerShows('the pangti clicked', (s) => s.seen);
  });

  await check('Search by first letters, and open the result', async () => {
    await type('.input-box', await app(searchLetters, SHABAD));
    await appHas('the Shabad first', (s) => s.found.length && s.found[0].shabad === SHABAD);
    await until('it in the results', 5, async () => (await app(count, '.search-list')) > 0);
    await sleep(150);
    await click('.search-list');
    await viewerShows('its first pangti', (s) => s.verse === ids[0] && s.seen);
  });

  await check('Search type: Anywhere to begin with, also in a narrow window', async () => {
    const same = (list, n) => async () => {
      const t = await app(searchType);
      return t.list === list && t.shown === n && t.used === n;
    };
    const widen = (w) =>
      app.send('Emulation.setDeviceMetricsOverride', {
        width: w,
        height: height || 900,
        deviceScaleFactor: 1,
        mobile: false,
      });
    await widen(1600);
    await until('Anywhere in a wide window', 5, same(false, 1));
    await widen(1366);
    await until('Anywhere in a narrow window', 5, same(true, 1));
    await app(pickSearchType, '0');
    await until('First Letter (Start) picked', 5, same(true, 0));
    await app(pickSearchType, '1');
    await until('Anywhere again', 5, same(true, 1));
    if (height) await widen(width);
    else await app.send('Emulation.clearDeviceMetricsOverride');
  });

  await check('Arrow keys and a click move the slide', async () => {
    // on the slide, and marked in the controller's list
    const bothShow = async (n) => {
      await viewerShows(`pangti ${n + 1}`, (s) => s.verse === ids[n] && s.seen);
      await until(`pangti ${n + 1} marked in the list`, 6, () =>
        app(count, `#line-${n}.shabad-pane-active, #line-${n} .shabad-pane-active`),
      );
      await sleep(100); // no sevadaar presses the next key sooner
    };
    await app(() => document.activeElement.blur());
    await press('ArrowRight');
    await bothShow(1);
    await press('ArrowRight');
    await bothShow(2);
    await press('ArrowLeft');
    await bothShow(1);
    await click('#line-3 .verse-content');
    await bothShow(3);
  });

  await check('Slide settings: Next Line, larivaar, left align, font size', async () => {
    const { fontSize } = await app(appState);
    const was = await viewerShows('the next line', (s) => s.nextLine > 0);
    await inSettings(async () => {
      await toggle('displayNextLine');
      await viewerShows('no next line', (s) => s.nextLine === 0);
      await toggle('displayNextLine');
      await viewerShows('the next line again', (s) => s.nextLine > 0);
      await toggle('larivaar');
      await viewerShows('larivaar', (s) => s.larivaar > 0);
      await toggle('larivaar');
      await toggle('leftAlign');
      await viewerShows('it on the left', (s) => s.left && !s.larivaar);
      await toggle('leftAlign');
      await app(act, ['userSettings', 'setGurbaniFontSize', fontSize - 2]);
      await viewerShows('smaller letters', (s) => !s.left && s.size < was.size);
      await app(act, ['userSettings', 'setGurbaniFontSize', fontSize]);
      await viewerShows('the size as before', (s) => s.size === was.size);
    });
  });

  await check('Teleprompter settings leave the slide as it is', async () => {
    await inSettings(async () => {
      await toggle('webTeleprompterLarivaar');
      await toggle('webTeleprompterVishraam');
      const on = await app(() => {
        const s = window.__store.getState().userSettings; // eslint-disable-line no-underscore-dangle
        return [
          s.webTeleprompterLarivaar,
          s.webTeleprompterVishraam,
          s.larivaar,
          s.displayVishraams,
        ];
      });
      if (String(on) !== 'true,true,false,false') throw new Error(`switched ${on}`);
      await viewerShows('no larivaar', (s) => !s.larivaar);
      // A label that belongs to another setting's switch would change that one.
      const wrong = await app(() =>
        [...document.querySelectorAll('.switch label')]
          .filter((label) => label.control !== label.parentElement.querySelector('input'))
          .map((label) => label.htmlFor),
      );
      if (wrong.length) throw new Error(`these change another setting: ${wrong}`);
      await toggle('webTeleprompterVishraam');
      await toggle('webTeleprompterLarivaar');
    });
  });

  await check('A theme changes the slide', async () => {
    const { theme } = await viewer(slide);
    await inSettings(async () => {
      const other = theme === 'theme-khalsa-gold' ? 'floral' : 'khalsa-gold';
      await click(`.${other}-tile`);
      await viewerShows('the theme', (s) => s.theme === `theme-${other}` && s.seen);
      await click(`.${theme.replace('theme-', '')}-tile`);
      await viewerShows('the first theme', (s) => s.theme === theme && s.seen);
    });
  });

  // Scroll mode is the Akhand Paath view
  const glides = async (what, to) => {
    const watching = viewer(watchList);
    await until('the list to be watched', 5, () => viewer(isWatched));
    await to();
    const at = await watching;
    const moved = Math.abs(at[at.length - 1] - at[0]);
    const biggest = Math.max(...at.slice(1).map((y, i) => Math.abs(y - at[i])));
    if (moved < 20) throw new Error(`${what}: the list did not move`);
    if (biggest > moved * 0.6) throw new Error(`${what}: the list jumped, it did not scroll`);
  };
  await check('Scroll mode: the whole Shabad as a list', async () => {
    await inSettings(() => toggle('akhandpatt'));
    const s = await viewerShows('the list', (v) => v.list && v.rows.length > 1 && v.seen);
    if (String(s.rows) !== String(ids)) throw new Error('not every pangti once, in order');
    if (s.verse !== ids[3]) throw new Error('it lost its place');
    if (!(await app(appState)).nextLine) throw new Error('it turned Next Line off');
    await sleep(1700); // a new list is held in its place while it is drawn
  });
  await check('Scroll mode: scrolls to the next pangti and back to the asthai', async () => {
    await glides('next pangti', () => press('ArrowRight'));
    const s = await viewerShows('the 5th pangti', (v) => v.verse === ids[4] && v.seen);
    if (s.top > 0.4) throw new Error('the pangti is not at the top');
    await app(act, ['navigator', 'setActiveVerseId', ids[ids.length - 2]]);
    await sleep(1500);
    // as Voice Autopilot does it
    await glides('back to the asthai', () => app(act, ['navigator', 'setActiveVerseId', ids[1]]));
    await viewerShows('the 2nd pangti', (v) => v.verse === ids[1] && v.seen);
  });
  await check('Scroll mode: scrolls when the computer has animations off', async () => {
    const motion = (value) =>
      viewer.send('Emulation.setEmulatedMedia', {
        features: [{ name: 'prefers-reduced-motion', value }],
      });
    await motion('reduce');
    try {
      await glides('next pangti', () => press('ArrowRight'));
    } finally {
      await motion('');
    }
  });
  await check('Scroll mode: another Shabad, then one pangti again', async () => {
    await type('.input-box', await app(searchLetters, NEXT_SHABAD));
    await appHas('the Shabad first', (s) => s.found.length && s.found[0].shabad === NEXT_SHABAD);
    await sleep(150);
    await click('.search-list');
    await viewerShows(
      'its list, at its pangti',
      (s) => String(s.rows) === String(nextIds) && s.verse === nextIds[0] && s.seen,
    );
    await inSettings(() => toggle('akhandpatt'));
    await viewerShows('one pangti', (s) => !s.list && s.rows.length === 1 && s.seen);
  });

  await check('Waheguru, Mool Mantra and blank slides', async () => {
    if (await app(count, '.shortcut-drawer-inactive')) await click('.quick-tray');
    // These buttons are rebuilt each time the Shabad on screen changes, and now and then a click is
    // lost to that (PR 2426 fixed it in the Data build). Until it is fixed here, click once more and say so.
    let again = 0;
    const button = async (nth, what, test) => {
      const clickIt = () => click('.shortcut-drawer .tray-item-icon', { nth });
      await clickIt();
      const seen = () => viewer(slide).then((s) => test(s) && s);
      return until(what, 2, seen).catch(async () => {
        again += 1;
        await clickIt();
        return viewerShows(what, test);
      });
    };
    const waheguru = await button(2, 'the Waheguru slide', (s) => s.notice && !s.verse);
    await button(1, 'the Mool Mantra', (s) => s.notice && s.notice !== waheguru.notice);
    await button(3, 'the blank slide', (s) => s.notice === '' && !s.verse);
    await click('#line-1 .verse-content');
    await viewerShows('Gurbani again', (s) => s.verse === nextIds[1] && s.seen);
    return again ? `a click was lost ${again} time(s)` : '';
  });

  await check('An announcement', async () => {
    const text = 'Test announcement';
    await click('#tool-announcement');
    await type('.announcement-text', text);
    await click('.announcement-slide-btn');
    await viewerShows('it', (s) => s.notice === text);
    await click('#tool-announcement');
    await click('#line-2 .verse-content');
    await viewerShows('Gurbani again', (s) => s.verse === nextIds[2] && s.seen);
  });

  await check('Shabad overview comes up and goes away', async () => {
    await app(act, ['navigator', 'setShabadOverview', { shabadId: NEXT_SHABAD, verseId: null }]);
    await viewerShows('the overview', (s) => s.overview > 0);
    await click('#line-1 .verse-content');
    await viewerShows('the pangti', (s) => s.overview === 0 && s.verse === nextIds[1] && s.seen);
  });

  await check('Sundar Gutka: a Bani opens and moves', async () => {
    await click('#tool-sunder-gutka');
    await click('.nitnem-bani');
    await appHas('a Bani', (s) => s.bani);
    const first = await viewerShows(
      'its first pangti',
      (s) => s.seen && !nextIds.includes(s.verse),
    );
    await press('ArrowRight');
    await viewerShows('its next pangti', (s) => s.seen && s.verse !== first.verse);
  });

  await check('A ceremony opens', async () => {
    const { theme } = await viewer(slide);
    await click('#tool-ceremonies');
    await click('.current-cer-theme');
    await appHas('a ceremony', (s) => s.ceremony && !s.bani);
    await viewerShows('its first line', (s) => s.rows.length === 1 && s.theme === theme);
  });

  await check('History goes back to the Shabad', async () => {
    await click('.misc-button');
    const nth = await app((id) => {
      const { verseHistory, historyOrder } = window.__store.getState().navigator; // eslint-disable-line no-underscore-dangle
      const shown = historyOrder === 'newest' ? verseHistory : verseHistory.slice().reverse();
      return shown.findIndex((v) => v.type === 'shabad' && v.shabadId === id);
    }, SHABAD);
    if (nth < 0) throw new Error('the Shabad is not in the history');
    await click('.history-item', { nth });
    await viewerShows('the first Shabad', (s) => ids.includes(s.verse) && s.seen);
  });

  await check('The livestream overlay answers', async () => {
    const port = await app(overlayPort);
    const page = await fetch(`http://127.0.0.1:${port}/`);
    if (!page.ok || !/<html/i.test(await page.text())) throw new Error(`status ${page.status}`);
  });

  await check('The other workspaces open, and back', async () => {
    const names = await app(() =>
      [...document.querySelectorAll('.workspace-name')].map((e) => e.textContent.trim()),
    );
    const [single, presenter, panes] = names;
    await click('.workspace-name', { label: panes });
    await until('3 panes', 6, async () => (await app(count, '.multipane-grid .shabad-pane')) === 3);
    await click('.workspace-name', { label: single });
    await until('the single display', 6, () => app(count, '.single-display-pane'));
    await click('.workspace-name', { label: presenter });
    await until('Presenter', 6, () => app(count, '.navigator-row .misc-pane'));
    await viewerShows('the slide as before', (s) => ids.includes(s.verse) && s.seen);
  });

  await check(
    'Next pangti speed: Early at first, and a choice reaches the Paath follower',
    async () => {
      if (!(await app(openAutopilotTab))) throw new Error('no Voice Autopilot tab');
      const uses = (stop) =>
        until(`speed ${stop}`, 5, async () => (await app(speedInUse)) === stop);
      await uses(4);
      await click('#vf-settings-gear');
      await click('#vf-opt-paath-early-8');
      await uses(8);
      await click('#vf-opt-paath-early-0');
      await uses(0);
      await click('#vf-opt-paath-early-4');
      await uses(4);
      await click('#vf-settings-gear');
    },
  );

  await check('"Waheguru slide in pauses": soon at first, and a choice is kept', async () => {
    const pick = (n) =>
      until(`the choice ${n}`, 5, async () => (await app(appState)).pauseSlide === n);
    await pick(0);
    await click('#vf-settings-gear');
    await click('#vf-opt-pause-30');
    await pick(30);
    await click('#vf-opt-pause-never');
    await pick(-1);
    await click('#vf-opt-pause-0');
    await pick(0);
    await click('#vf-settings-gear');
  });

  await check('"Open and start by itself" is off until it is switched on', async () => {
    const on = async () => (await app(appState)).autoOpen;
    if ((await on()) !== false) throw new Error('on at first');
    await click('#vf-settings-gear');
    await click('#vf-advanced-toggle');
    await click('#vf-opt-auto-open');
    await until('the switch to be on', 5, async () => (await on()) === true);
    await click('#vf-opt-auto-open');
    await until('the switch to be off', 5, async () => (await on()) === false);
    await click('#vf-settings-gear');
    if (await app(count, '.vf2-stop')) throw new Error('the switch started Autopilot at once');
  });

  // The computer has only its own microphone, as the guide's sevadaar does.
  const onlyLaptopMic = () => {
    const md = navigator.mediaDevices;
    const real = md.enumerateDevices;
    const mic = { kind: 'audioinput', deviceId: 'ci', groupId: 'ci', label: 'Built-in Microphone' };
    const more = [];
    md.enumerateDevices = async () => [{ ...mic }, ...more];
    window.ciPlugIn = (label) => {
      more.push({ kind: 'audioinput', deviceId: `ci-${label}`, groupId: `ci-${label}`, label });
      md.dispatchEvent(new Event('devicechange'));
    };
    window.ciRename = (label) => {
      mic.label = label;
      md.dispatchEvent(new Event('devicechange'));
    };
    // The level bar's microphone opens slowly, so it is still opening when the guide moves on.
    const realOpen = md.getUserMedia;
    window.ciBarTracks = [];
    md.getUserMedia = async (c) => {
      if (!c || !c.audio || c.audio.autoGainControl !== false) return realOpen.call(md, c);
      await new Promise((ok) => {
        setTimeout(ok, 300);
      });
      const stream = await realOpen.call(md, { audio: true });
      window.ciBarTracks.push(...stream.getTracks());
      return stream;
    };
    // eslint-disable-next-line global-require
    const { shell } = require('electron');
    const open = shell.openExternal;
    window.ciOpened = [];
    shell.openExternal = async (url) => window.ciOpened.push(url);
    window.ciRealMics = () => {
      md.enumerateDevices = real;
      md.getUserMedia = realOpen;
      shell.openExternal = open;
      md.dispatchEvent(new Event('devicechange'));
    };
    md.dispatchEvent(new Event('devicechange'));
  };
  await check(
    'Connection guide: links, the keyboard, and the laptop mic is not the mixer',
    async () => {
      if (!(await app(openAutopilotTab))) throw new Error('no Voice Autopilot tab');
      await app(onlyLaptopMic);
      try {
        const gone = () =>
          until('the guide to close', 5, async () => !(await app(count, '.vf-cg')));
        await until('the reminder', 5, () => app(count, '.vf-mic-strip-how'));
        await click('.vf-mic-strip-how');
        await click('.vf-cg-card', { nth: 1 }); // a separate laptop
        await click('.vf-cg-card', { nth: 0 }); // there's a mixer
        await click('.vf-cg-card', { nth: 2 }); // XLR only
        await click('.vf-cg-card', { nth: 0 }); // right beside the laptop: the audio interface
        await click('.vf-cg-buy a');
        await sleep(300);
        const links = await app(() => window.ciOpened);
        if (links.length !== 1) throw new Error(`a link opened ${links.length} times`);
        await press('Escape');
        await gone();
        const focus = await app(() => document.activeElement.className);
        if (!/vf-mic-strip-how/.test(focus)) throw new Error(`the keyboard went to "${focus}"`);

        await click('.vf-mic-strip-how');
        await click('.vf-cg-card', { nth: 0 }); // the same computer
        await click('.vf-cg-cta'); // on to the sound check, or the end
        if (await app(count, '.vf-cg-card.is-row')) await click('.vf-cg-card.is-row', { nth: 0 });
        await until('the last screen', 5, () => app(count, '.vf-cg-cta.is-start'));
        if (await app(count, '.vf-cg-connected'))
          throw new Error('the laptop mic was called the mixer');
        const title = () => app(() => document.querySelector('#vf-cg-title').textContent);
        const before = await title();
        await app(() => window.ciRename('Microphone (Realtek Audio)')); // a name that does not tell
        await until('the question', 5, async () => (await title()) !== before);
        if (await app(count, '.vf-cg-connected'))
          throw new Error('an unknown input was called the mixer');
        await click('.vf-cg-ul'); // the mixer is wired into this input
        await until('the mixer screen', 5, () => app(count, '.vf-cg-connected'));
        await press('Escape');
        await gone();
        await sleep(600);
        const open = await app(() => ({
          all: window.ciBarTracks.length,
          live: window.ciBarTracks.filter((t) => t.readyState === 'live').length,
        }));
        if (!open.all || open.live)
          throw new Error(`${open.live} of ${open.all} microphones left open by the level bar`);

        // Not the laptop's microphone any more: the reminder is back, and a mixer is plugged in.
        await app(() => window.ciRename('MacBook Microphone'));
        await app(() => window.ciPlugIn('Scarlett Solo USB'));
        const chosen = () => app(() => localStorage.getItem('vf-mic-device'));
        const was = await chosen();
        await click('.vf-mic-strip-how');
        await click('.vf-cg-card', { nth: 0 });
        await until('the guide to pick the mixer', 5, async () => /Scarlett/.test(await chosen()));
        await press('Escape');
        await gone();
        if ((await chosen()) !== was)
          throw new Error('closing the guide kept the mixer it had picked');
      } finally {
        // The reminder goes with the pretend microphone, and the start button moves up into its place.
        const top = () => {
          const el = document.querySelector('.vf-ap-mic');
          return el ? el.getBoundingClientRect().top : null;
        };
        await app(() => window.ciRealMics());
        await until('the start button to stay in place', 5, async () => {
          const was = await app(top);
          await sleep(400);
          return was !== null && was === (await app(top));
        });
      }
    },
  );

  if (key) {
    await check(`Voice Autopilot finds the Shabad within ${LISTEN_S} s of listening`, async () => {
      if (!(await app(openAutopilotTab))) throw new Error('no Voice Autopilot tab');
      await click('.vf-ap-mic');
      await until('Autopilot to start', 10, () => app(count, '.vf2-stop'));
      // the overview is up: Autopilot has to take it down when it moves
      await app(act, ['navigator', 'setShabadOverview', { shabadId: SHABAD, verseId: null }]);
      const wanted = key.shabads[0].ids.map(String);
      const t = Date.now();
      await until('the right Shabad on screen', LISTEN_S, async () => {
        const now = await app(appState);
        return wanted.includes(String(now.shabad)) && !now.slideUp;
      });
      const took = Math.round((Date.now() - t) / 1000);
      const rows = await app(shabadRows, (await app(appState)).shabad);
      await viewerShows('that Shabad', (s) => rows.includes(s.verse) && s.seen);
      if ((await app(appState)).overview) throw new Error('the Shabad overview stayed up');
      return `found in ${took} s`;
    });

    await check(
      'Performance mode changes while Autopilot listens, with the Shabad on screen',
      async () => {
        const sung = key.shabads.flatMap((s) => s.ids.map(String)); // the recording changes Shabad too
        const { mode } = await app(speechNow);
        const went = [];
        const changeTo = async (next) => {
          const t = Date.now();
          await click(`#vf-opt-speech-${next}`);
          await until(`${next} to listen`, 20, async () => {
            const now = await app(speechNow);
            return now.mode === next && now.windows > 0;
          });
          went.push(`${next} in ${((Date.now() - t) / 1000).toFixed(1)} s`);
          await app(speechNow);
          await sleep(4000);
          if ((await app(speechNow)).windows < 3) throw new Error(`${next} hears nothing`);
          if (!(await app(count, '.vf2-stop'))) throw new Error('Autopilot stopped');
          const now = await app(appState);
          if (!sung.includes(String(now.shabad)) || now.slideUp)
            throw new Error('the Shabad left the screen');
        };
        await click('#vf-settings-gear');
        await changeTo(mode === 'full' ? 'stream' : 'full');
        await changeTo(mode);
        await click('#vf-opt-speech-auto');
        await click('#vf-settings-gear');
        return went.join(', ');
      },
    );

    await check('Voice Autopilot stops', async () => {
      await click('.vf2-stop');
      await until('the start button again', 10, () => app(count, '.vf-ap-mic'));
    });
  }

  await check('No new errors in either window', async () => {
    const fresh = [...new Set(errors)].filter((e) => !KNOWN_ERRORS.some((k) => k.test(e)));
    if (fresh.length) throw new Error(fresh.join(' | ').replace(/\s+/g, ' ').slice(0, 600));
  });
  return results;
}

module.exports = { checks, setUp, until };
