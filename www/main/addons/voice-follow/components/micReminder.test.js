// Unit tests for micReminder.js — run with: node --test www/main/addons/voice-follow/components/
const { describe, it, beforeEach } = require('node:test');
const assert = require('node:assert/strict');

const { shouldWarn, choose, reminderKind, chosenAsPhone, KEY } = require('./micReminder');

const fakeStorage = () => {
  const data = {};
  return {
    getItem: (k) => (k in data ? data[k] : null),
    setItem: (k, v) => {
      data[k] = v;
    },
  };
};
const LAPTOP = 'MacBook Pro Microphone (Built-in)';

describe('Khalis Autopilot microphone warning', () => {
  let storage;
  beforeEach(() => {
    storage = fakeStorage();
  });

  it('warns about the computer microphone, a webcam, a phone and Bluetooth', () => {
    ['laptop', 'webcam', 'phone', 'bluetooth'].forEach((kind) =>
      assert.equal(shouldWarn(kind, 'Some input', storage), true),
    );
  });

  it('says nothing for a mixer, a virtual input or an input it does not know', () => {
    ['mixer', 'virtual', 'other'].forEach((kind) =>
      assert.equal(shouldWarn(kind, 'Some input', storage), false),
    );
    assert.equal(shouldWarn('laptop', '', storage), false);
  });

  it('still warns when an older version saved "later" or "cant"', () => {
    ['later', 'cant'].forEach((choice) => {
      storage.setItem(KEY, JSON.stringify({ [LAPTOP]: { choice, at: Date.now() } }));
      assert.equal(shouldWarn('laptop', LAPTOP, storage), true, choice);
    });
  });

  it('"mixer" stops the warning for that input only', () => {
    choose(LAPTOP, 'mixer', 0, storage);
    assert.equal(shouldWarn('laptop', LAPTOP, storage), false);
    assert.equal(shouldWarn('laptop', 'Microphone Array (Realtek)', storage), true);
  });

  it('ignores an unknown answer and survives a damaged saved value', () => {
    choose(LAPTOP, 'whatever', 0, storage);
    assert.equal(shouldWarn('laptop', LAPTOP, storage), true);
    storage.setItem(KEY, '{not json');
    assert.equal(shouldWarn('laptop', LAPTOP, storage), true);
  });

  it('warns only for inputs that surely are not the mixer', () => {
    // [kind from micKind, input name, kind the warning uses]
    const cases = [
      ['laptop', 'MacBook Pro Microphone (Built-in)', 'laptop'],
      ['laptop', 'Microphone Array (Realtek(R) Audio)', 'laptop'],
      ['laptop', 'Internal Microphone', 'laptop'],
      ['laptop', 'Microphone (Realtek(R) Audio)', 'other'],
      ['laptop', 'Rear Pink In (Realtek High Definition Audio)', 'other'],
      ['laptop', 'Microphone (Realtek USB Audio)', 'other'],
      ['bluetooth', 'AirPods Pro', 'bluetooth'],
      ['bluetooth', 'Headset (WH-1000XM4 Hands-Free)', 'bluetooth'],
      ['bluetooth', 'Headset Microphone (Plantronics Blackwire)', 'other'],
      ['webcam', 'FaceTime HD Camera', 'webcam'],
      ['mixer', 'USB Audio CODEC', 'mixer'],
    ];
    cases.forEach(([kind, label, want]) => assert.equal(reminderKind(kind, label), want, label));
  });

  it('a phone picked on purpose gets no warning', () => {
    const phone = 'Sevadaar\u2019s iPhone Microphone';
    assert.equal(shouldWarn('phone', phone, storage), true);
    assert.equal(chosenAsPhone(phone, storage), false);
    choose(phone, 'phone', 0, storage);
    assert.equal(shouldWarn('phone', phone, storage), false);
    assert.equal(chosenAsPhone(phone, storage), true);
    assert.equal(chosenAsPhone('MacBook Pro Microphone (Built-in)', storage), false);
  });
});
