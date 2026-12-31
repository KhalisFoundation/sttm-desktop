// Unit tests for micReminder.js — run with: node --test www/main/addons/voice-follow/components/
const { describe, it, beforeEach } = require('node:test');
const assert = require('node:assert/strict');

const {
  adviceFor,
  choose,
  chooseAtEnd,
  resetRun,
  reminderKind,
  chosenAsPhone,
  KEY,
  REASK_MS,
} = require('./micReminder');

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
const DAY = 24 * 60 * 60 * 1000;

describe('Khalis Autopilot microphone reminder', () => {
  let storage;
  beforeEach(() => {
    storage = fakeStorage();
    resetRun();
  });

  it('shows the strip for the computer microphone, a webcam, a phone and Bluetooth', () => {
    ['laptop', 'webcam', 'phone', 'bluetooth'].forEach((kind) =>
      assert.equal(adviceFor(kind, 'Some input', 0, storage), 'strip'),
    );
  });

  it('says nothing for a mixer, a virtual input or an input it does not know', () => {
    ['mixer', 'virtual', 'other'].forEach((kind) =>
      assert.equal(adviceFor(kind, 'Some input', 0, storage), 'none'),
    );
    assert.equal(adviceFor('laptop', '', 0, storage), 'none');
  });

  it('"later" leaves a note for this run and the strip again on the next run', () => {
    choose(LAPTOP, 'later', 0, storage);
    assert.equal(adviceFor('laptop', LAPTOP, 1, storage), 'note');
    resetRun(); // the app was restarted
    assert.equal(adviceFor('laptop', LAPTOP, 2, storage), 'strip');
  });

  it('"cant" keeps only the note, and asks again after 60 days', () => {
    choose(LAPTOP, 'cant', 0, storage);
    resetRun();
    assert.equal(adviceFor('laptop', LAPTOP, 59 * DAY, storage), 'note');
    assert.equal(adviceFor('laptop', LAPTOP, REASK_MS, storage), 'strip');
  });

  it('"mixer" stops the reminder for that input only', () => {
    choose(LAPTOP, 'mixer', 0, storage);
    resetRun();
    assert.equal(adviceFor('laptop', LAPTOP, 400 * DAY, storage), 'none');
    assert.equal(adviceFor('laptop', 'Microphone Array (Realtek)', 0, storage), 'strip');
  });

  it('ignores an unknown answer and survives a damaged saved value', () => {
    choose(LAPTOP, 'whatever', 0, storage);
    assert.equal(adviceFor('laptop', LAPTOP, 0, storage), 'strip');
    storage.setItem(KEY, '{not json');
    assert.equal(adviceFor('laptop', LAPTOP, 0, storage), 'strip');
  });

  it('reminds only for inputs that surely are not the mixer', () => {
    // [kind from micKind, input name, kind the reminder uses]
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

  it('the end of the guide answers for the input picked in it, and keeps "cant"', () => {
    choose(LAPTOP, 'cant', 0, storage);
    chooseAtEnd('laptop', LAPTOP, false, 1, storage);
    resetRun();
    assert.equal(adviceFor('laptop', LAPTOP, 2, storage), 'note'); // still the 60-day answer
    assert.equal(adviceFor('webcam', 'Webcam', 2, storage), 'strip');
    chooseAtEnd('webcam', 'Webcam', false, 2, storage);
    assert.equal(adviceFor('webcam', 'Webcam', 3, storage), 'note'); // this run
    resetRun();
    assert.equal(adviceFor('webcam', 'Webcam', 4, storage), 'strip'); // and again the next
    chooseAtEnd('laptop', LAPTOP, true, 5, storage);
    assert.equal(adviceFor('laptop', LAPTOP, 100 * DAY, storage), 'none');
  });

  it('a phone picked on purpose gets no reminder, on this run and the next', () => {
    const phone = 'Sevadaar\u2019s iPhone Microphone';
    assert.equal(adviceFor('phone', phone, 0, storage), 'strip');
    assert.equal(chosenAsPhone(phone, storage), false);
    choose(phone, 'phone', 0, storage);
    assert.equal(adviceFor('phone', phone, 1, storage), 'none');
    resetRun();
    assert.equal(adviceFor('phone', phone, 2, storage), 'none');
    assert.equal(chosenAsPhone(phone, storage), true);
    assert.equal(chosenAsPhone('MacBook Pro Microphone (Built-in)', storage), false);
  });
});
