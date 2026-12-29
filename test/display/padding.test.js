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
