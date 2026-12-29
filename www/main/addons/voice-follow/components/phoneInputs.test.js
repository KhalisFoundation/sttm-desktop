// Unit tests for phoneInputs.js — run with: node --test www/main/addons/voice-follow/components/
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');

const { isPhoneInput, phoneInputs, namesHidden, noInputs, phonePageUrl } = require('./phoneInputs');

const input = (deviceId, label) => ({ kind: 'audioinput', deviceId, label });

describe('Phone as the microphone', () => {
  it('knows an iPhone or iPad input by its name', () => {
    assert.equal(isPhoneInput('Sevadaar’s iPhone Microphone'), true);
    assert.equal(isPhoneInput('Hall iPad Microphone'), true);
  });

  it('does not count the computer, a mixer or a phone-as-webcam app', () => {
    [
      'MacBook Pro Microphone (Built-in)',
      'USB Audio CODEC',
      'Iriun Webcam Audio',
      'DroidCam Virtual Audio',
      'EpocCam Microphone',
      'iPhone Webcam (Camo)',
      '',
      undefined,
    ].forEach((label) => assert.equal(isPhoneInput(label), false, String(label)));
  });

  it('lists each phone once and leaves out the default alias and other kinds', () => {
    const list = phoneInputs([
      input('default', 'Default - Sevadaar’s iPhone Microphone'),
      input('a1', 'Sevadaar’s iPhone Microphone'),
      input('a1', 'Sevadaar’s iPhone Microphone'),
      input('b2', 'MacBook Pro Microphone (Built-in)'),
      { kind: 'videoinput', deviceId: 'c3', label: 'Sevadaar’s iPhone Camera' },
    ]);
    assert.deepEqual(
      list.map((d) => d.deviceId),
      ['a1'],
    );
  });

  it('sees when input names are hidden because the microphone is not allowed yet', () => {
    assert.equal(namesHidden([input('a', ''), input('b', '')]), true);
    assert.equal(namesHidden([input('a', ''), input('b', 'USB Audio CODEC')]), false);
    assert.equal(namesHidden([]), false);
  });

  it('builds the address for the QR code', () => {
    const page = 'https://example.org/mic';
    assert.equal(
      phonePageUrl(page, 'ABC-DEF', 'https://api.sikhitothemax.org'),
      'https://example.org/mic?c=ABC-DEF',
    );
    assert.equal(
      phonePageUrl(page, 'ABC-DEF', 'http://localhost:9000'),
      'https://example.org/mic?c=ABC-DEF&api=http%3A%2F%2Flocalhost%3A9000',
    );
    assert.equal(phonePageUrl(page, '', ''), '');
  });

  it('knows a computer that offers no microphone at all', () => {
    assert.equal(noInputs([]), true);
    assert.equal(noInputs([{ kind: 'audiooutput', deviceId: 'a', label: 'Speakers' }]), true);
    assert.equal(noInputs([input('a', 'USB Audio CODEC')]), false);
    // Names hidden (not allowed yet) is still an input.
    assert.equal(noInputs([input('', '')]), false);
    // A list not read yet is not "none".
    assert.equal(noInputs(undefined), false);
  });
});
