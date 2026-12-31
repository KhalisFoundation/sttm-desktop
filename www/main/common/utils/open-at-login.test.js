const { test } = require('node:test');
const assert = require('node:assert/strict');
const { setOpenAtLogin } = require('./open-at-login');

const fakeApp = ({ isPackaged = true, refuses = false } = {}) => {
  const app = { isPackaged, openAtLogin: false, asked: 0 };
  app.setLoginItemSettings = ({ openAtLogin }) => {
    app.asked += 1;
    if (!refuses) app.openAtLogin = openAtLogin;
  };
  app.getLoginItemSettings = () => ({ openAtLogin: app.openAtLogin });
  return app;
};

test('Mac and Windows: on and off again', () => {
  ['darwin', 'win32'].forEach((platform) => {
    const app = fakeApp();
    assert.equal(setOpenAtLogin(app, platform, true), true);
    assert.equal(app.openAtLogin, true);
    assert.equal(setOpenAtLogin(app, platform, false), true);
    assert.equal(app.openAtLogin, false);
  });
});

test('says so when the system refuses', () => {
  assert.equal(setOpenAtLogin(fakeApp({ refuses: true }), 'win32', true), false);
});

test('a development run and Linux never touch the system', () => {
  const dev = fakeApp({ isPackaged: false });
  assert.equal(setOpenAtLogin(dev, 'darwin', true), false);
  assert.equal(setOpenAtLogin(dev, 'darwin', false), true);
  const linux = fakeApp();
  assert.equal(setOpenAtLogin(linux, 'linux', true), false);
  assert.equal(dev.asked + linux.asked, 0);
});
