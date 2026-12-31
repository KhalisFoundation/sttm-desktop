// The page of connect-guide.test.js: the real microphone warning and connection guide in real React.
// Texts show as their keys, so the checks do not depend on the wording.
const path = require('path');
const { createRequire } = require('module');
const babel = require('@babel/core');
const React = require('react');
const { createRoot } = require('react-dom/client');

const MAIN = path.resolve(__dirname, '../../www/main');
const loaded = new Map();
function load(file) {
  if (loaded.has(file)) return loaded.get(file).exports;
  const mod = { exports: {} };
  loaded.set(file, mod);
  const real = createRequire(file);
  const requireForTest = (id) => {
    if (id === 'electron') return { shell: { openExternal: async () => {} } };
    if (/\/i18n$/.test(id)) return { i18n: { t: (key) => key.split('.').pop() } };
    if (id === './ConnectGuide') return load(path.join(path.dirname(file), 'ConnectGuide.jsx'));
    if (/\/mic-check$/.test(id)) return load(path.join(MAIN, 'common/mic-check/index.jsx'));
    return real(id);
  };
  const { code } = babel.transformFileSync(file, {
    configFile: false,
    babelrc: false,
    presets: [
      [require.resolve('@babel/preset-env'), { targets: { node: '18' } }],
      require.resolve('@babel/preset-react'),
    ],
  });
  // eslint-disable-next-line no-new-func
  new Function('require', 'module', 'exports', code)(requireForTest, mod, mod.exports);
  return mod.exports;
}

const MicAdvice = load(path.join(MAIN, 'addons/voice-follow/components/MicAdvice.jsx')).default;

const LAPTOP = { deviceId: 'laptop', label: 'Built-in Microphone' };
const MIXER = { deviceId: 'mixer', label: 'Scarlett Solo USB' };
// No sound is needed: the level bar's microphone does not open.
navigator.mediaDevices.getUserMedia = async () => {
  throw new Error('no microphone in this test');
};

const settle = () =>
  new Promise((r) => {
    setTimeout(r, 60);
  });
const all = (selector) => [...document.querySelectorAll(selector)];
const click = async (selector, nth = 0) => {
  const el = all(selector)[nth];
  if (!el) throw new Error(`nothing to click: ${selector} (${nth})`);
  el.click();
  await settle();
};
const warned = () => all('.vf-mic-warn').length === 1;
const title = () => document.querySelector('#vf-cg-title').textContent;

// The guide open on a computer with these microphones, listening through the laptop's.
const open = async (mics, onPhone) => {
  localStorage.clear();
  const now = {};
  const Panel = () => {
    const [micId, setMicId] = React.useState('laptop');
    now.mic = micId;
    const shownMic = mics.find((d) => d.deviceId === micId);
    const guide = { mics, shownMic, chosenMic: micId, onPickMic: setMicId, onStart() {}, onPhone };
    return React.createElement(MicAdvice, { label: shownMic.label, guide });
  };
  const root = createRoot(document.getElementById('root'));
  root.render(React.createElement(Panel));
  await settle();
  await click('.vf-mic-warn-how');
  return { now, close: () => root.unmount() };
};
const escape = async () => {
  document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  await settle();
};
// "The same computer", the sound check, "Yes, sound is coming through".
const toTheEnd = async () => {
  await click('.vf-cg-card', 0);
  await click('.vf-cg-cta');
  await click('.vf-cg-card.is-row', 0);
  return title();
};
const otherOptions = () => click('.vf-cg-foot .vf-cg-ul', 0);

exports.walk = async () => {
  const seen = { otherOptions: {} };

  let guide = await open([LAPTOP]);
  await otherOptions();
  seen.otherOptions.withoutPhone = all('.vf-cg-card').length;
  guide.close();
  guide = await open([LAPTOP], () => {});
  await otherOptions();
  seen.otherOptions.withPhone = all('.vf-cg-card').length;
  guide.close();

  guide = await open([LAPTOP]);
  seen.backFromEnd = { end: await toTheEnd() };
  await click('.vf-cg-back');
  seen.backFromEnd.after = title();
  guide.close();

  guide = await open([LAPTOP, MIXER]);
  await click('.vf-cg-card', 0);
  seen.warning = { mixerPicked: warned(), guideOpen: all('.vf-cg').length > 0 };
  seen.closedEarly = { during: guide.now.mic };
  await escape();
  seen.closedEarly.after = guide.now.mic;
  seen.warning.laptopBack = warned();
  guide.close();

  guide = await open([LAPTOP, MIXER]);
  seen.closedAtEnd = { end: await toTheEnd() };
  await escape();
  seen.closedAtEnd.after = guide.now.mic;
  guide.close();

  guide = await open([LAPTOP, MIXER]);
  seen.keptLaptop = { end: await toTheEnd() };
  await click('.vf-cg-back');
  await click('.vf-cg-back');
  await click('.vf-cg-back');
  await otherOptions();
  await click('.vf-cg-card', 1); // Keep the laptop mic
  seen.keptLaptop.after = guide.now.mic;
  seen.keptLaptop.open = all('.vf-cg').length > 0;
  seen.warning.keptLaptop = warned();
  await click('.vf-mic-warn-how');
  await otherOptions();
  await click('.vf-cg-card', 2); // Set it up later
  seen.warning.later = warned() && all('.vf-cg').length === 0;
  seen.warning.buttons = all('.vf-mic-warn button').length;
  guide.close();
  return seen;
};
