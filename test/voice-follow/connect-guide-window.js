// The hidden window of connect-guide.test.js (Electron main process): never shown, never focused.
// Its folder (guide.html, and this window's own profile) is made and removed by the test.
const path = require('path');
const { app, BrowserWindow } = require('electron');

const work = process.argv[process.argv.length - 1];
app.setPath('userData', work);
app.disableHardwareAcceleration();
if (app.dock) app.dock.hide();

const run = async () => {
  await app.whenReady();
  const win = new BrowserWindow({
    show: false,
    width: 1366,
    height: 720,
    webPreferences: { nodeIntegration: true, contextIsolation: false, backgroundThrottling: false },
  });
  win.webContents.on('console-message', (e, level, message) => console.error(message));
  await win.loadFile(path.join(work, 'guide.html'));
  const page = JSON.stringify(path.join(__dirname, 'connect-guide-page.js'));
  const seen = await win.webContents.executeJavaScript(`require(${page}).walk()`);
  await new Promise((r) => {
    process.stdout.write(`GUIDE ${JSON.stringify(seen)}\n`, r);
  });
};

setTimeout(() => {
  console.error('timed out');
  app.exit(1);
}, 60000);
run().then(
  () => app.exit(0),
  (e) => {
    console.error(e);
    app.exit(1);
  },
);
