// Khalis Autopilot starts by itself once, after the details form was sent (AutopilotGate.jsx).
const assert = require('node:assert/strict');
const os = require('os');
const { test } = require('node:test');
const Module = require('module');

// There is no Electron here: what app modules ask it for as they load.
const nothing = () => {};
let micAccess = null;
const app = { getPath: () => os.tmpdir(), getVersion: () => 'test', isPackaged: false };
const ipcRenderer = {
  send: nothing,
  on: nothing,
  removeListener: nothing,
  invoke: async (channel) => (channel === 'voice-follow:mic-access' ? micAccess : null),
};
const remote = { app, require: () => ({ store: { get: () => null, set: nothing } }) };
const load = Module._load;
Module._load = function loadForTest(request, ...rest) {
  if (request === 'electron') return { app, ipcRenderer, remote, shell: {} };
  if (request === '@electron/remote') return remote;
  return load.call(this, request, ...rest);
};
const { createDriver } = require('./component-driver');

const SLOT = { slot: true }; // the Autopilot panel is on screen

// Draw the component once and run its start effect `runs` times.
const draw = async ({ asked = true, slot = SLOT, access = 'granted', runs = 1, press } = {}) => {
  micAccess = access;
  const effects = [];
  const askedChanges = [];
  let opened = 0;
  let stopped = 0;
  let denied = false;
  const driver = await createDriver({
    userData: os.tmpdir(), // no Gurbani is looked up here
    replay: true,
    appState: { autopilotStartAsked: asked },
    autopilotSlot: slot,
    onEffect: (run, deps) => effects.push({ run, deps }),
    onEvent: ({ type, asked: value }) => type === 'start-asked' && askedChanges.push(value),
    onState: (value, name) => {
      if (name === 'setMicDenied') denied = value;
    },
    audioHooks: {
      getUserMedia: async () => {
        opened += 1;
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
    const mine = effects.filter(
      ({ deps }) => deps && deps.length === 2 && deps[0] === asked && deps[1] === slot,
    );
    assert.equal(mine.length, 1);
    for (let i = 0; i < runs; i += 1) mine[0].run();
    if (press) await driver.takeOver();
    await new Promise((resolve) => {
      setTimeout(resolve, 50);
    });
    await driver.drain();
    return { opened, stopped, denied, askedChanges };
  } finally {
    await driver.stop();
  }
};

test('it starts once after the form, and the request to start is used up', async () => {
  const once = { opened: 1, stopped: 0, denied: false, askedChanges: [false] };
  assert.deepEqual(await draw(), once);
  assert.deepEqual(await draw({ runs: 2 }), once);
});

test('it waits while the welcome or the Search tab is showing', async () => {
  assert.deepEqual(await draw({ slot: null }), {
    opened: 0,
    stopped: 0,
    denied: false,
    askedChanges: [],
  });
});

test('an ordinary launch does not start it', async () => {
  assert.equal((await draw({ asked: false })).opened, 0);
});

test('a blocked microphone shows its own screen instead', async () => {
  const { opened, denied, askedChanges } = await draw({ access: 'denied' });
  assert.deepEqual(
    { opened, denied, askedChanges },
    { opened: 0, denied: true, askedChanges: [false] },
  );
});

test('Start pressed at the same moment gives one run, still running', async () => {
  const { opened, stopped } = await draw({ press: true });
  assert.deepEqual({ opened, stopped }, { opened: 1, stopped: 0 });
});
