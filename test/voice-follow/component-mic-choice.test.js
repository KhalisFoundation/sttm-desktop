// Start after another microphone was picked while the hidden run listens (the connection guide ends
// this way): Autopilot must hear the picked one, and keep a hidden run that already does.
const assert = require('node:assert/strict');
const os = require('os');
const { test } = require('node:test');
const Module = require('module');

// There is no Electron here: what app modules ask it for as they load.
const nothing = () => {};
const app = { getPath: () => os.tmpdir(), getVersion: () => 'test', isPackaged: false };
const ipcRenderer = {
  send: nothing,
  on: nothing,
  removeListener: nothing,
  invoke: async () => null,
};
const remote = { app, require: () => ({ store: { get: () => null, set: nothing } }) };
const load = Module._load;
Module._load = function loadForTest(request, ...rest) {
  if (request === 'electron') return { app, ipcRenderer, remote, shell: {} };
  if (request === '@electron/remote') return remote;
  return load.call(this, request, ...rest);
};
const { createDriver } = require('./component-driver');

const listen = async (picked) => {
  const opened = [];
  let stopped = 0;
  const driver = await createDriver({
    userData: os.tmpdir(), // no Gurbani is looked up here
    replay: true,
    audioHooks: {
      getUserMedia: async ({ audio }) => {
        opened.push(audio.deviceId ? audio.deviceId.exact : 'default');
        return {
          getTracks: () => [
            {
              stop: () => {
                stopped += 1;
              },
            },
          ],
        };
      },
    },
    engineOverride: {
      ready: async () => {},
      isReady: () => true,
      createRecognizer: async () => ({ push: async () => null }),
      createFollower: async () => ({ push: async () => null }),
    },
  });
  try {
    driver.chooseMic('laptop');
    await driver.begin(); // the hidden run
    driver.chooseMic(picked);
    await driver.takeOver(); // Start
    return { opened: [...opened], stopped };
  } finally {
    await driver.stop();
  }
};

test('Start opens the microphone picked after the hidden run began', async () => {
  assert.deepEqual(await listen('mixer'), { opened: ['laptop', 'mixer'], stopped: 1 });
});

test('Start keeps a hidden run that hears the chosen microphone', async () => {
  assert.deepEqual(await listen('laptop'), { opened: ['laptop'], stopped: 0 });
});
