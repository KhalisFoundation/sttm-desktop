// Main process: the hidden second window, where the other model of the A/B runs the same harness
// (page.jsx). Only the main window may ask for it, and all it can do is answer the main window: the
// messages both ways go through here.
const path = require('path');
const { PACKS } = require('../shadow/slots');

const CHANNEL = 'voice-follow:second';

function registerSecondWindow({ ipcMain, window, createWindow, onWindow = () => {} }) {
  let second = null; // { win, bundle, up, waiting: messages sent before its page was up }
  const alive = (w) => !!w && !w.isDestroyed();
  const toMain = (msg) => {
    const w = window();
    if (alive(w)) w.webContents.send(CHANNEL, msg);
  };
  const close = () => {
    const s = second;
    second = null;
    if (s && alive(s.win)) s.win.destroy();
  };
  const open = (bundle) => {
    if (second && alive(second.win) && second.bundle === bundle) return;
    close();
    const win = createWindow({
      show: false,
      width: 800,
      height: 600,
      webPreferences: {
        nodeIntegration: true,
        contextIsolation: false,
        nodeIntegrationInWorker: true,
        backgroundThrottling: false, // hidden, but it must keep time
        // Its own storage (gone at quit): not the main window's microphone, phone or model choice.
        partition: 'voice-follow-second',
      },
    });
    const s = { win, bundle, up: false, waiting: [] };
    second = s;
    onWindow(win);
    win.webContents.on('render-process-gone', (_e, details) => {
      if (second !== s) return;
      close();
      toMain({ type: 'gone', reason: details.reason });
    });
    win.loadFile(path.join(__dirname, '../../../../second.html'), {
      query: { bundle, pack: PACKS[bundle] },
    });
  };
  ipcMain.on(CHANNEL, (event, msg) => {
    const w = window();
    if (alive(w) && event.sender === w.webContents) {
      if (msg.type === 'open') {
        if (Object.prototype.hasOwnProperty.call(PACKS, msg.bundle)) open(msg.bundle);
      } else if (msg.type === 'close') close();
      else if (second && second.up) second.win.webContents.send(CHANNEL, msg);
      else if (second && msg.type !== 'audio') second.waiting.push(msg);
      return;
    }
    if (!second || !alive(second.win) || event.sender !== second.win.webContents) return;
    if (msg.type === 'up') {
      second.up = true;
      second.waiting.splice(0).forEach((m) => second.win.webContents.send(CHANNEL, m));
    }
    toMain(msg);
  });
  return {
    owns: (sender) => !!second && alive(second.win) && sender === second.win.webContents,
    close,
    dispose() {
      ipcMain.removeAllListeners(CHANNEL);
      close();
    },
  };
}

module.exports = { registerSecondWindow, CHANNEL };
