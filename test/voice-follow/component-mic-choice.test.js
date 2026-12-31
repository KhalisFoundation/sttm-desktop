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

// `before` and `after`: the microphones plugged in when the hidden run begins and at Start.
const listen = async (first, picked, { before = ['laptop', 'mixer'], after = before } = {}) => {
  const opened = [];
  let stopped = 0;
  let here = before;
  const driver = await createDriver({
    userData: os.tmpdir(), // no Gurbani is looked up here
    replay: true,
    audioHooks: {
      getUserMedia: async ({ audio }) => {
        const id = audio.deviceId && audio.deviceId.exact;
        if (id && !here.includes(id)) throw Object.assign(new Error(), { name: 'NotFoundError' });
        opened.push(id || 'default');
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
    driver.pluggedIn(before);
    driver.chooseMic(first);
    await driver.begin(); // the hidden run
    here = after;
    driver.pluggedIn(after);
    driver.chooseMic(picked);
    await driver.takeOver(); // Start
    return { opened: [...opened], stopped };
  } finally {
    await driver.stop();
  }
};

test('Start opens the microphone picked after the hidden run began', async () => {
  assert.deepEqual(await listen('laptop', 'mixer'), { opened: ['laptop', 'mixer'], stopped: 1 });
});

test('Start keeps a hidden run that hears the chosen microphone', async () => {
  assert.deepEqual(await listen('laptop', 'laptop'), { opened: ['laptop'], stopped: 0 });
});

test('Start opens the chosen microphone when it was plugged in after the hidden run began', async () => {
  assert.deepEqual(
    await listen('mixer', 'mixer', { before: ['laptop'], after: ['laptop', 'mixer'] }),
    {
      opened: ['default', 'mixer'],
      stopped: 1,
    },
  );
});

test('Start keeps the hidden run while the chosen microphone is still unplugged', async () => {
  assert.deepEqual(await listen('mixer', 'mixer', { before: ['laptop'] }), {
    opened: ['default'],
    stopped: 0,
  });
});
