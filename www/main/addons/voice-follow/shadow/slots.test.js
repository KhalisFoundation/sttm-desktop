// Whose turn it is. Run with: node --test www/main/addons/voice-follow/shadow/slots.test.js
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');

const store = new Map();
global.window = {
  localStorage: { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, v) },
};
const startApp = () => {
  delete require.cache[require.resolve('./slots')];
  return require('./slots'); // eslint-disable-line global-require
};

describe('A/B turns', () => {
  it('the other model drives after a Stop, and after a restart', () => {
    store.clear();
    let app = startApp();
    const first = app.turn();
    const second = app.other(first);
    assert.equal(startApp().turn(), first); // opened and closed without a Start: still its turn
    app.drove(first);
    assert.equal(app.turn(), second); // Stop, Start
    app = startApp();
    assert.equal(app.turn(), second); // Stop, restart, Start
    app.drove(second);
    assert.equal(startApp().turn(), first); // restart without a Stop
  });

  it('a stored value it does not know is ignored', () => {
    store.set('vf-ab-drove', 'x');
    const app = startApp();
    assert.ok(app.BUNDLES.includes(app.turn()));
  });
});
