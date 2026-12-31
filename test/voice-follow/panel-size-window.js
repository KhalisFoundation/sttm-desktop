// The hidden window of panel-size.test.js (Electron main process): never shown, never focused.
// Its folder (panel.html, and this window's own profile) is made and removed by the test.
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
    useContentSize: true,
    width: 1366,
    height: 720,
    webPreferences: { nodeIntegration: true, contextIsolation: false, backgroundThrottling: false },
  });
  win.webContents.on('console-message', (e, level, message) => console.error(message));
  await win.loadFile(path.join(work, 'panel.html'));
  const js = (code) => win.webContents.executeJavaScript(code);
  await js(`require(${JSON.stringify(path.join(__dirname, 'panel-size-page.js'))}); 0`);
  const sizes = [];
  // One width after the other: the page measures the window it is in.
  await [1040, 1366, 1920].reduce(
    (done, width) =>
      done.then(async () => {
        win.setContentSize(width, 720);
        sizes.push(...(await js(`window.panelSizes(${width})`)));
      }),
    Promise.resolve(),
  );
  await new Promise((r) => {
    process.stdout.write(`PANEL ${JSON.stringify(sizes)}\n`, r);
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
