const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { openWindow } = require('./app-window');

const folder = (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sttm-padding-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
};
const setPadding = (type, value) => ({
  settingType: 'viewerSettings',
  actionName: 'setPadding',
  payload: { type, value },
});

test('the slide still follows after the same padding arrives twice (quick clicks)', (t) => {
  const win = openWindow(folder(t));
  const slide = win.slide();
  win.receive('update-viewer-setting', setPadding('right', 4));
  win.receive('update-viewer-setting', setPadding('right', 4));
  win.receive('update-viewer-setting', setPadding('right', 8));
  win.receive('update-viewer-setting', {
    settingType: 'navigator',
    actionName: 'setActiveVerseId',
    payload: 12,
  });
  assert.strictEqual(slide.getState().viewerSettings.containerPadding.right, 8);
  assert.strictEqual(slide.getState().navigator.activeVerseId, 12);
});

test('the Quick Tools and Padding Tools menus can be set to what they already are', (t) => {
  const slide = openWindow(folder(t)).slide();
  const { setQuickToolsOpen, setPaddingToolsOpen } = slide.getActions().viewerSettings;
  setQuickToolsOpen(false);
  setPaddingToolsOpen(false);
  setPaddingToolsOpen(true);
  assert.strictEqual(slide.getState().viewerSettings.paddingToolsOpen, true);
  setQuickToolsOpen(true);
  assert.strictEqual(slide.getState().viewerSettings.paddingToolsOpen, false);
});

const file = (dir) => path.join(dir, 'user-data.json');
const saved = (dir) => JSON.parse(fs.readFileSync(file(dir), 'utf8'));
const DEFAULT = { left: 48, top: 20, right: 0, bottom: 0 };
// what the main window and the slide start with
const startPadding = (dir) => {
  const main = openWindow(dir).controller().getState().viewerSettings.containerPadding;
  const slide = openWindow(dir).slide().getState().viewerSettings.containerPadding;
  assert.deepStrictEqual({ ...slide }, { ...main });
  return { ...main };
};
const choose = (dir, sides) => {
  const win = openWindow(dir);
  win.controller();
  Object.entries(sides).forEach(([type, value]) =>
    win.receive('update-global-setting', setPadding(type, value)),
  );
  return win;
};

test('a padding is still there after a restart, 0 too, and the other settings are kept', (t) => {
  const dir = folder(t);
  // a settings file from a version that did not save padding
  fs.writeFileSync(file(dir), JSON.stringify({ 'gurbani-font-size': 6, larivaar: false }));
  assert.deepStrictEqual(startPadding(dir), DEFAULT);

  const win = choose(dir, { left: 0, top: 0, right: 12 });
  assert.strictEqual(win.sent.filter((m) => m.channel === 'update-viewer-setting').length, 3);
  const chosen = { left: 0, top: 0, right: 12, bottom: 0 };
  assert.deepStrictEqual(startPadding(dir), chosen);
  assert.strictEqual(saved(dir)['gurbani-font-size'], 6);
  assert.strictEqual(saved(dir).larivaar, false);

  // another setting changed later does not undo it
  const later = openWindow(dir).controller();
  later.getActions().viewerSettings.setPadding({ type: 'right', value: 16 });
  later.getActions().userSettings.setGurbaniFontSize(7);
  assert.strictEqual(saved(dir)['gurbani-font-size'], 7);
  assert.deepStrictEqual(startPadding(dir), { ...chosen, right: 16 });
});

test('a new profile and a damaged settings file start with the default padding', (t) => {
  const dir = folder(t);
  assert.deepStrictEqual(startPadding(dir), DEFAULT);
  ['', '{"container-padding":{"left":0', 'not json'].forEach((text) => {
    fs.writeFileSync(file(dir), text);
    assert.deepStrictEqual(startPadding(dir), DEFAULT, text);
  });
  choose(dir, { left: 0 });
  assert.deepStrictEqual(startPadding(dir), { ...DEFAULT, left: 0 });
});

test('a saved side that is not a usable number gets the default, the others stay', (t) => {
  const dir = folder(t);
  [null, 'x', 7, [], { left: null, top: '8', right: -4, bottom: 400 }].forEach((padding) => {
    fs.writeFileSync(file(dir), JSON.stringify({ 'container-padding': padding }));
    assert.deepStrictEqual(startPadding(dir), DEFAULT, JSON.stringify(padding));
  });
  fs.writeFileSync(file(dir), JSON.stringify({ 'container-padding': { left: 0, top: 'x' } }));
  assert.deepStrictEqual(startPadding(dir), { ...DEFAULT, left: 0 });
});
