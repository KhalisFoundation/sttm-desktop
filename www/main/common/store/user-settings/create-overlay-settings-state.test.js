const test = require('node:test');
const assert = require('node:assert');
const path = require('path');
const Module = require('module');
const babel = require('@babel/core');

// The module is an ES module that saves to disk and talks to the main process: build it as the
// app does, with stand-ins for those two.
const load = (written) => {
  const file = path.join(__dirname, 'create-overlay-settings-state.js');
  const mod = new Module(file, module);
  mod.filename = file;
  mod.paths = module.paths;
  const stubs = {
    fs: { writeFileSync: (_path, text) => written.push(JSON.parse(text)) },
    electron: { ipcRenderer: { send: () => {} } },
    'easy-peasy': { action: (fn) => fn },
    '../../utils': {
      convertToCamelCase: (key, pascal) => {
        const camel = key.replace(/-(\w)/g, (_, c) => c.toUpperCase());
        return pascal ? camel[0].toUpperCase() + camel.slice(1) : camel;
      },
    },
  };
  const original = mod.require.bind(mod);
  mod.require = (id) => stubs[id] || original(id);
  // eslint-disable-next-line no-underscore-dangle
  mod._compile(babel.transformFileSync(file).code, file);
  return mod.exports.default;
};

const schema = {
  'toggle-announcement': { initialValue: true },
  'show-translation': { initialValue: true },
  padding: { initialValue: 0.5 },
};

test('saved off and 0 are kept; only a setting never saved gets its default', () => {
  const state = load([])(schema, { baniOverlay: { 'toggle-announcement': false, padding: 0 } }, '');
  assert.strictEqual(state.toggleAnnouncement, false);
  assert.strictEqual(state.padding, 0);
  assert.strictEqual(state.showTranslation, true);
});

test('a switch turned off is still off after a restart', () => {
  const written = [];
  const create = load(written);
  const state = create(schema, { baniOverlay: {} }, '');
  state.setShowTranslation({}, false);
  const restarted = create(schema, written[0], '');
  assert.strictEqual(restarted.showTranslation, false);
});
