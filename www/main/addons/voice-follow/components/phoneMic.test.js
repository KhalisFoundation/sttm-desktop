// Phone-app default microphone is passed over when another input exists. Run: node --test <this file>
const { it } = require('node:test');
const assert = require('node:assert');
const { avoidPhoneDefault } = require('./phoneMic');

const mic = (deviceId, label) => ({ kind: 'audioinput', deviceId, label });
const iriunDefault = mic('default', 'Default - Microphone (Iriun Webcam #4)');
const iriun = mic('i', 'Microphone (Iriun Webcam #4)');
const wireless = mic('w', 'Microphone (Wireless Microphone) (3547:0407)');

it('Hicksville: default Iriun, wireless plugged in -> wireless', () => {
  assert.strictEqual(avoidPhoneDefault([iriunDefault, iriun, wireless]), 'w');
});

it('Iriun is the only input -> keep the default', () => {
  assert.strictEqual(avoidPhoneDefault([iriunDefault, iriun]), null);
});

it('a normal default is never changed (mixer, NDI, Dante, laptop mic)', () => {
  ['USB Audio CODEC', 'NDI Webcam Input', 'DVS Receive 1-2', 'Microphone Array (Intel)'].forEach(
    (l) => {
      assert.strictEqual(
        avoidPhoneDefault([mic('default', `Default - ${l}`), mic('a', l), iriun]),
        null,
      );
    },
  );
});

it('no labels yet (no permission) -> keep the default', () => {
  assert.strictEqual(avoidPhoneDefault([mic('default', ''), mic('a', '')]), null);
});

it('the communications alias is never picked', () => {
  const comms = mic('communications', 'Communications - Wireless');
  assert.strictEqual(avoidPhoneDefault([iriunDefault, comms, iriun]), null);
});
