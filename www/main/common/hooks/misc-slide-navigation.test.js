const { test } = require('node:test');
const assert = require('node:assert/strict');
const { setImmediate: tick } = require('node:timers/promises');
const path = require('path');
const Module = require('module');
const babel = require('@babel/core');
const React = require('react');
const defaults = require('../../../configs/navigator-settings.json');

const noop = () => {};
const i18n = { i18n: { t: (k) => k } };
const counter = { add: noop, flush: noop };
const analytics = { track: noop, trackShabadOpen: noop, createCounter: () => counter };
const row = (ID) => ({ ID, Gurmukhi: `line-${ID}`, toJSON: () => ({ Gurmukhi: `line-${ID}` }) });
const pane = { activeShabad: 100, activeVerse: 200, baniType: 'shabad', versesRead: [200] };

function load(name, mocks = {}) {
  const file = require.resolve(path.resolve(__dirname, name));
  const mod = new Module(file, module);
  mod.filename = file;
  mod.paths = module.paths;
  const original = mod.require.bind(mod);
  mod.require = (id) => (Object.hasOwn(mocks, id) ? mocks[id] : original(id));
  // eslint-disable-next-line no-underscore-dangle
  mod._compile(babel.transformFileSync(file).code, file);
  return mod.exports;
}

const shabad = '../../navigator/shabad';
const utils = {
  ...load(`${shabad}/utils/change-verse.js`),
  ...load(`${shabad}/utils/change-home-verse.js`),
  ...load(`${shabad}/utils/filter-verse-items.js`),
  scrollToVerse: noop,
  saveToHistory: noop,
  isFlowerVerse: () => false,
};

// Explicit render steps let us inspect the IPC sent before and after each load.
async function setup(t, other = {}, [shabadId, verseId] = [100, 200]) {
  const sent = [];
  global.window = { socket: { emit: (_, data) => sent.push(data) } };
  t.after(() => Reflect.deleteProperty(global, 'window'));
  const lines = [];
  const nav = {
    ...structuredClone(defaults),
    activePaneId: 1,
    activeShabadId: 100,
    activeVerseId: 200,
    pane1: pane,
    pane2: other,
    favShabad: [{ id: 1, shabadId, verseId }],
  };
  const userSettings = { defaultPaneId: 1, autoplayDelay: 5, currentWorkspace: 'Default' };
  const state = { app: {}, userSettings, navigator: nav };
  function setter(_, name) {
    const key = name[3].toLowerCase() + name.slice(4);
    return (value) => {
      nav[key] = key.startsWith('pane') ? structuredClone({ ...nav[key], ...value }) : value;
    };
  }
  const actions = new Proxy({}, { get: setter });
  let hooks;
  let index;
  let effects;
  function useState(initial) {
    const slots = hooks;
    const i = index++;
    if (!(i in slots)) slots[i] = initial;
    return [slots[i], (v) => Reflect.set(slots, i, v)];
  }
  function useEffect(run, deps) {
    const slots = hooks;
    const i = index++;
    const prev = slots[i];
    if (prev && deps?.every((d, j) => Object.is(d, prev.deps[j]))) return;
    effects.push(() => {
      prev?.cleanup?.();
      slots[i] = { deps, cleanup: run() };
    });
  }
  function mount(component) {
    const slots = [];
    t.after(() => slots.forEach((s) => s?.cleanup?.()));
    return (props) => {
      hooks = slots;
      index = 0;
      effects = [];
      const tree = component(props);
      effects.forEach((run) => run());
      return tree;
    };
  }
  let recording = false;
  function send(channel, data) {
    if (channel !== 'show-line' || !recording) return;
    const { currentPane, activeVerseId, Line } = JSON.parse(data);
    assert.equal(Line.Gurmukhi, `line-${activeVerseId}`);
    lines.push(`${currentPane}:${activeVerseId}`);
  }
  const mocks = {
    react: { ...React, useState, useEffect, useRef: (v) => useState({ current: v })[0] },
    'easy-peasy': {
      useStoreState: (select) => select(state),
      useStoreActions: (select) => select({ navigator: actions, userSettings: {} }),
    },
    electron: { ipcRenderer: { send } },
    '@electron/remote': { getGlobal: () => ({ trackEvent: noop }) },
    'react-virtuoso': { Virtuoso: 'virtuoso' },
    'is-online': async () => false,
    '../constants/slidedb': { slideStrings: { waheguru: 'vwihgurU' } },
    '../i18n': i18n,
    '../../../common/i18n': i18n,
    '../../../common/analytics': analytics,
    '../../common/analytics': analytics,
    '../../../banidb': { getVerse: async () => 'line' },
    '../../../common/constants/api-urls': {},
    '../../common/sttm-ui': { ShabadVerse: 'verse' },
    './ShabadOverviewRow': { hasOverview: () => false },
    './utils': utils,
    '../utils': {
      loadShabad: (id) => tick(id === 100 ? [row(200), row(201)] : [row(400), row(401)]),
      loadCeremony: () => tick([[row(301), row(305)]]),
    },
  };
  const { useSlides } = load('useSlides.js', mocks);
  const { ShabadText } = load(`${shabad}/ShabadText.jsx`, mocks);
  const { FavoritePane } = load('../../navigator/misc/components/favoritePane.jsx', mocks);
  const fav = mount(FavoritePane);
  const panes = [null, mount(ShabadText), mount(ShabadText)];
  function render(id = 1, changes = {}) {
    Object.assign(nav, changes);
    const p = nav[`pane${id}`];
    return panes[id]({
      currentPane: id,
      shabadId: p.activeShabad,
      baniType: p.baniType,
      paneAttributes: p,
      setPaneAttributes: actions[`setPane${id}`],
    });
  }
  const both = () => [render(), render(2)];
  function find(tree, match) {
    if (Array.isArray(tree)) return tree.reduce((n, c) => n || find(c, match), null);
    if (!tree?.props) return null;
    return match(tree) ? tree.props : find(tree.props.children, match);
  }
  function click(id, vid) {
    const list = find(render(id), (el) => el.type === 'virtuoso');
    const i = list.data.findIndex((v) => v.verseId === vid);
    list.itemContent(i, list.data[i]).props.updateTraversedVerse(vid, i);
  }
  async function pick(paneId) {
    fav({ paneId });
    await tick();
    find(fav({ paneId }), (el) => el.props.className === 'fav-item gurmukhi').onClick();
  }
  if (other.activeShabad) render(2);
  render();
  await tick();
  both();
  if (other.activeShabad) click(1, 200);
  recording = true;
  render(1, { isMiscSlide: true });
  const insert = (paneId) => useSlides().displayAnandSahibBhog({ paneId });
  return { nav, lines, render, both, click, pick, insert, sent, useSlides, userSettings };
}

test('a line click, dismiss or closing overview restores just the intended line', async (t) => {
  const { nav, lines, render, click } = await setup(t);
  click(1, 200);
  render();
  assert.deepEqual(lines, ['1:200']);
  nav.isMiscSlide = true;
  click(1, 201);
  render();
  assert.deepEqual(lines, ['1:200', '1:201']);
  render(1, { isMiscSlide: true });
  render(1, { isMiscSlide: false });
  render(1, { isMiscSlide: true });
  render(1, { isMiscSlide: false, shabadOverview: { shabadId: 100 } });
  assert.deepEqual(lines, ['1:200', '1:201', '1:201']);
  render(1, { shabadOverview: null });
  assert.deepEqual(lines, ['1:200', '1:201', '1:201', '1:201']);
});

test('favorites restore the same or a different line of an open shabad', async (t) => {
  const { nav, lines, render, click, pick } = await setup(t);
  nav.shabadOverview = { shabadId: 100 };
  await pick();
  render();
  render();
  assert.deepEqual([nav.isMiscSlide, nav.shabadOverview, lines], [false, null, ['1:200']]);
  click(1, 201);
  render();
  render(1, { isMiscSlide: true });
  await pick();
  render();
  render();
  assert.deepEqual(lines, ['1:200', '1:201', '1:200']);
});

[true, false].forEach((ceremony) => {
  const kind = ceremony ? 'quick insert' : 'favorite';
  test(`${kind} waits for pane 2, then reopens it without showing pane 1`, async (t) => {
    const env = await setup(t, {}, [300, 400]);
    const { nav, lines, both, render, insert, pick, click, useSlides, sent } = env;
    env.userSettings.currentWorkspace = 'WORKSPACES.MULTI_PANE';
    nav.shabadOverview = { shabadId: 100 };
    const open = ceremony ? insert : pick;
    await open(2);
    both();
    if (ceremony) insert(2);
    both();
    assert.deepEqual([nav.isMiscSlide, nav.activePaneId, lines], [true, 1, []]);
    await tick();
    both();
    both();
    assert.deepEqual([nav.isMiscSlide, nav.shabadOverview, nav.activePaneId], [false, null, 2]);
    assert.deepEqual(lines, [ceremony ? '2:301' : '2:400']);
    if (ceremony) {
      assert.deepEqual([nav.isCeremonyBani, nav.ceremonyId], [true, 3]);
      assert.equal(sent.at(-1).type, 'ceremony');
      assert.equal(sent.at(-1).lineCount, 1);
      click(2, 305);
      render(2);
    }
    async function restore(show) {
      click(1, 200);
      both();
      show();
      both();
      lines.length = 0;
      await open(2);
      both();
      both();
      assert.deepEqual([nav.isMiscSlide, nav.activePaneId], [false, 2]);
      assert.deepEqual(lines, [ceremony ? '2:305' : '2:400']);
    }
    await restore(() => useSlides().displayWaheguruSlide({}));
    if (ceremony) {
      insert(2);
      both();
      assert.deepEqual(lines, ['2:305']);
      await restore(() => useSlides().displayBlankViewer({}));
      await restore(() => Object.assign(nav, { isMiscSlide: true, isAnnouncement: true }));
    }
  });
});

test('another pane with the same shabad must not take back focus', async (t) => {
  const { nav, lines, both, pick } = await setup(t, pane, [100, 201]);
  await pick(2);
  both();
  both();
  both();
  assert.deepEqual([nav.activePaneId, lines], [2, ['2:201']]);
});

test('a late ceremony cannot override a newer click', async (t) => {
  const { insert, both, click, nav, lines } = await setup(t);
  insert(2);
  both();
  click(1, 201);
  both();
  await tick();
  both();
  assert.deepEqual([nav.activePaneId, lines], [1, ['1:201']]);
});
