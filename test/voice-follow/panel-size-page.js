// The page of panel-size.test.js: the real Navigator, SearchPane and VoiceFollow in real React.
// The engine, database, analytics and the other panes' contents are stubbed. As in
// component-driver.js, a test-only bridge is added in memory; the shipped UI has none of it.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createRequire } = require('module');
const babel = require('@babel/core');
const React = require('react');
const { createRoot } = require('react-dom/client');
const { flushSync } = require('react-dom');

const MAIN = path.resolve(__dirname, '../../www/main');
const COMPONENT = path.join(MAIN, 'addons/voice-follow/components/VoiceFollow.jsx');
const strings = require('../../www/locales/en.json');

// What promises and React ask a value for, to tell a thenable or a class component.
const NOT_ON_STUBS = [
  'then',
  'prototype',
  'defaultProps',
  'propTypes',
  'contextTypes',
  'getDerivedStateFromProps',
  '$$typeof',
];
// Anything can be read from or called on a stub; as a component it draws nothing.
const stub = () =>
  new Proxy(() => null, {
    get: (t, k) => {
      if (k === '__esModule') return true;
      if (NOT_ON_STUBS.includes(k)) return undefined;
      if (k === Symbol.toPrimitive) return () => '';
      return stub();
    },
  });

// The one-time welcome has been answered: this page measures the running panel behind it.
window.localStorage.setItem('vfWelcomed', '1');

const state = {
  navigator: { activeShabadId: 1 },
  app: {
    autopilotEnabled: true,
    autopilotLive: true,
    autopilotLevel: 'open',
    autopilotRequest: { filled: true },
  },
  userSettings: { voiceFollowEnabled: true, currentWorkspace: 'presenter', baniLength: 'short' },
};
const otherPane = { __esModule: true };
otherPane.default = () =>
  React.createElement(
    'div',
    { className: 'pane-container viewer-pane' },
    React.createElement('div', { className: 'pane' }),
  );
otherPane.MiscPane = otherPane.default;

const translate = (key) => key.split('.').reduce((o, k) => (o ? o[k] : o), strings) || key;
// What is drawn for real, besides the plain rule files next to VoiceFollow.
const REAL = [
  'navigator/search/components/SearchPane',
  'addons/voice-follow/access',
  'common/sttm-ui/pane',
  'addons/voice-follow/components/',
  'addons/voice-follow/engine/compared',
  'addons/voice-follow/shadow/config',
  'common/utils/results-translit',
].map((p) => path.join(MAIN, p));
const NOT_REAL =
  /(AutopilotIntro|AutopilotSettingsMenu|AutopilotSettingsPanel|HwCheck|HelpLinks|MicAdvice|PhoneMic|phoneLink|devAudio|vfAnalytics)$/;

const loaded = new Map();
function load(file) {
  if (loaded.has(file)) return loaded.get(file).exports;
  const mod = { exports: {} };
  loaded.set(file, mod);
  const real = createRequire(file);
  const requireForTest = (id) => {
    if (id === 'electron') return stub();
    if (id === '@electron/remote') return { app: { getPath: () => os.tmpdir() } };
    if (id === 'easy-peasy') return { useStoreState: (f) => f(state), useStoreActions: stub };
    // VoiceFollow's effects start the microphone, timers and warm-up: layout needs none of them.
    if (id === 'react' && file === COMPONENT)
      return { ...React, __esModule: true, default: React, useEffect: () => {} };
    if (!id.startsWith('.')) return real(id);
    // The speech model is already here: no download to show.
    if (id === '../engine' && /ModelDownload\.jsx$/.test(file))
      return { downloading: () => null, downloadMb: () => 0, onDownload: () => () => {} };
    if (/\/(ViewerPane|ShabadPane|misc\/components)$/.test(id)) return otherPane;
    if (/\/common\/hooks$/.test(id)) return { useSlides: () => ({}) };
    if (/\/i18n$/.test(id)) return { i18n: { t: translate } };
    if (/\/common\/utils$/.test(id))
      return { classNames: load(path.join(MAIN, 'common/utils/classnames.js')).default };
    const target = path.resolve(path.dirname(file), id);
    if (!REAL.some((r) => target.startsWith(r)) || NOT_REAL.test(target)) return stub();
    return load(
      ['', '.js', '.jsx', '/index.js', '/index.jsx']
        .map((ext) => target + ext)
        .find((f) => fs.existsSync(f) && fs.statSync(f).isFile()),
    );
  };
  let code = fs.readFileSync(file, 'utf8');
  if (file === COMPONENT) {
    const marker = '  const autopilotView = (';
    if (code.split(marker).length !== 2)
      throw new Error('Test bridge marker changed: update panel-size-page.js');
    code = code.replace(
      marker,
      `  window.panel = { setStatus, setCurrentView, setBoard, setShelf, setChangeCard, setHeard,
        visibleRef, curProfileRef, currentShabadIdRef,
        setRawChange: typeof setLiveCands === 'undefined' ? null : setLiveCands };\n${marker}`,
    );
  }
  code = babel.transformSync(code, {
    filename: file,
    configFile: false,
    babelrc: false,
    presets: [
      [require.resolve('@babel/preset-env'), { targets: { node: '18' } }],
      require.resolve('@babel/preset-react'),
    ],
  }).code;
  // eslint-disable-next-line no-new-func
  new Function('require', 'module', 'exports', '__dirname', code)(
    requireForTest,
    mod,
    mod.exports,
    path.dirname(file),
  );
  return mod.exports;
}

const Navigator = load(path.join(MAIN, 'navigator/Navigator.jsx')).default;
const VoiceFollow = load(COMPONENT).default;
const h = React.createElement;
flushSync(() =>
  createRoot(document.getElementById('navigator')).render(
    h('div', { className: 'launchpad' }, h(Navigator), h(VoiceFollow)),
  ),
);

const filler = (words) => Array.from({ length: words }, (_, i) => `filler${i}`).join(' ');
const shabad = (n) => ({ shabadId: 100 + n, verseId: n, line: filler(3 + n * 12), pct: 0.05 * n });
const shabads = (n) => Array.from({ length: n }, (_, i) => shabad(i + 1));
const CURRENT = { id: 1, line: 'filler line one' };
const LONG_HEARD = `${'fillerwordheard '.repeat(40)}\u0001word`; // settled words, then the last one

// The change being checked. A card drawn from the raw list (setLiveCands, unsteadied) once came
// back when older work was replayed; if it does again, it is filled here so its jump is measured.
const change = (p, c) => {
  p.setChangeCard(c);
  if (p.setRawChange)
    p.setRawChange({ sCur: 0, items: c ? [{ ...c, wins: 2, score: c.pct }] : [] });
};
const show = (step) => flushSync(() => step(window.panel));
const idle = (p) => {
  p.setHeard('');
  p.setShelf([]);
  change(p, null);
};
// In order, each on top of the one before.
const STEPS = [
  [
    'searching',
    (p) => {
      p.setCurrentView(null);
      p.setBoard([]);
      idle(p);
    },
  ],
  ['searching, long words heard', (p) => p.setHeard(LONG_HEARD)],
  [
    'no other Shabads',
    (p) => {
      idle(p);
      p.setCurrentView(CURRENT);
      p.setBoard([{ shabadId: 1, role: 'current', pct: 0.94 }]);
    },
  ],
  ['long words heard', (p) => p.setHeard(LONG_HEARD)],
  ['nothing heard', (p) => p.setHeard('')],
  ['one Shabad', (p) => p.setShelf(shabads(1))],
  ['a change is being checked', (p) => change(p, shabad(1))],
  ['the change is let go', (p) => change(p, null)],
  ['six Shabads', (p) => p.setShelf(shabads(6))],
  ['a change with a long line', (p) => change(p, shabad(6))],
  ['a change that is not in the list', (p) => change(p, { ...shabad(5), shabadId: 900 })],
  ['back to no other Shabads', idle],
];

const box = (q) => document.querySelector(q).getBoundingClientRect();
window.panelSizes = async (width) => {
  // The window's new size reaches the page a moment later.
  for (let i = 0; i < 100 && window.innerWidth !== width; i += 1) {
    // eslint-disable-next-line no-await-in-loop
    await new Promise((r) => {
      setTimeout(r, 20);
    });
  }
  if (window.innerWidth !== width) throw new Error(`window is ${window.innerWidth}, not ${width}`);
  const { visibleRef, currentShabadIdRef, curProfileRef } = window.panel;
  visibleRef.current = true;
  currentShabadIdRef.current = CURRENT.id;
  curProfileRef.current = { displayLines: [CURRENT.line, 'filler line two'], verses: [] };
  show((p) => p.setStatus('listening'));
  return STEPS.map(([step, run]) => {
    show(run);
    const body = document.querySelector('.vf2-body');
    const preview = document.querySelector('.navigator-row').children[1];
    return {
      window: width,
      step,
      following: !!document.querySelector('.vf2-now.is-following'),
      paneWidth: box('.search-pane').width,
      paneHeight: box('.search-pane').height,
      previewWidth: preview.getBoundingClientRect().width,
      bodyHeight: body.clientHeight,
      // Its height less the sideways scrollbar, which must not come and go.
      scrollArea: document.querySelector('.launchpad').clientHeight,
      textWidth: body.clientWidth,
      listTop: box('.vf2-shabads').top - body.getBoundingClientRect().top + body.scrollTop,
      headHeight: box('.vf2-shabads-head').height,
      rows: document.querySelectorAll('.vf2-shabad-row').length,
      changing: document.querySelectorAll('.vf2-change-tag').length,
      heard: document.querySelector('.vf2-heard-text').textContent.length,
    };
  });
};
