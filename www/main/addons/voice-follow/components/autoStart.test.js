const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createAutoStart, MIC_WAIT_MS, RETRY_MS, MAX_STARTS } = require('./autoStart');

const calm = {
  now: 0,
  on: true,
  presses: 0,
  listening: false,
  failed: false,
  micHere: true,
  phone: false,
};

test('never starts with the setting off', () => {
  assert.equal(createAutoStart(0)({ ...calm, on: false }), 'done');
});

test('starts once, then leaves Autopilot alone', () => {
  const step = createAutoStart(0);
  assert.equal(step(calm), 'start');
  assert.equal(step({ ...calm, now: 2000, presses: 1 }), 'wait'); // the model is loading
  assert.equal(step({ ...calm, now: 4000, presses: 1, listening: true }), 'done');
});

test('starts although a hidden run is already listening', () => {
  assert.equal(createAutoStart(0)({ ...calm, listening: true }), 'start');
});

test('waits for the chosen microphone, then starts without it', () => {
  const step = createAutoStart(0);
  assert.equal(step({ ...calm, micHere: false, now: MIC_WAIT_MS - 1 }), 'wait');
  assert.equal(step({ ...calm, micHere: false, now: MIC_WAIT_MS }), 'start');
});

test('waits for a chosen phone as long as it takes', () => {
  const step = createAutoStart(0);
  const phone = { ...calm, phone: true, now: MIC_WAIT_MS * 100 };
  assert.equal(step({ ...phone, micHere: false }), 'wait');
  assert.equal(step(phone), 'start');
});

test('a Start or Stop by the sevadaar ends it', () => {
  assert.equal(createAutoStart(0)({ ...calm, presses: 1 }), 'done');
  const step = createAutoStart(0);
  step(calm);
  assert.equal(step({ ...calm, now: RETRY_MS, presses: 2, failed: true }), 'done');
});

test('tries again after an error, a limited number of times', () => {
  const step = createAutoStart(0);
  let now = 0;
  let presses = 0;
  while (step({ ...calm, now, presses, failed: presses > 0 }) === 'start') {
    presses += 1;
    assert.equal(step({ ...calm, now: now + RETRY_MS - 1, presses, failed: true }), 'wait');
    now += RETRY_MS;
  }
  assert.equal(presses, MAX_STARTS);
});
