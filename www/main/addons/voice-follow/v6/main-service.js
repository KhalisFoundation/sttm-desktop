// Main process: runs the v6 engine (worker.js) in an Electron utility process and relays its
// messages to and from the presenter window, which is the only caller allowed.
const path = require('path');

const CHANNEL = 'voice-follow:v6';

function registerV6Service({ ipcMain, userData, window }) {
  let child = null;
  const toWindow = (msg) => {
    const w = window();
    if (w && !w.isDestroyed()) w.webContents.send(CHANNEL, msg);
  };
  const spawn = () => {
    // eslint-disable-next-line global-require
    const { utilityProcess } = require('electron');
    child = utilityProcess.fork(path.join(__dirname, 'worker.js'), [userData], {
      serviceName: 'Voice Autopilot v6',
    });
    child.on('message', toWindow);
    child.once('exit', (code) => {
      child = null;
      toWindow({ type: 'error', message: `v6 engine exited (${code})` });
    });
  };
  ipcMain.on(CHANNEL, (event, msg) => {
    const w = window();
    if (!w || w.isDestroyed() || event.sender !== w.webContents) return;
    if (!child) {
      if (msg.type !== 'start') return;
      spawn();
    }
    child.postMessage(msg);
  });
  return {
    dispose() {
      ipcMain.removeAllListeners(CHANNEL);
      if (child) child.kill();
      child = null;
    },
  };
}

module.exports = { registerV6Service, CHANNEL };
