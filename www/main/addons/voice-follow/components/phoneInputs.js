// Which inputs are a phone used as the microphone (PhoneMic.jsx).
//
// On a Mac, an iPhone signed in to the same Apple Account shows up by itself as an input named
// "<name>'s iPhone Microphone" (Continuity). Phone-as-webcam apps (Iriun, DroidCam, EpocCam, iVCam,
// Camo) are not counted: they are a virtual input on the computer and are often silent.
const PHONE = /\biphone\b|\bipad\b/i;
const APP = /iriun|droid ?cam|epoc ?cam|ivcam|\bcamo\b|webcam|virtual/i;

const isPhoneInput = (label) => PHONE.test(label || '') && !APP.test(label || '');

// The phone inputs in a list from enumerateDevices(), one per device.
const phoneInputs = (devices) => {
  const seen = new Set();
  return (devices || []).filter((d) => {
    if (!d || d.kind !== 'audioinput' || !isPhoneInput(d.label)) return false;
    if (d.deviceId === 'default' || d.deviceId === 'communications') return false;
    if (seen.has(d.deviceId)) return false;
    seen.add(d.deviceId);
    return true;
  });
};

// True when the system lists inputs but hides their names: the microphone has not been allowed yet.
const namesHidden = (devices) => {
  const inputs = (devices || []).filter((d) => d && d.kind === 'audioinput');
  return inputs.length > 0 && inputs.every((d) => !d.label);
};

// True when the system offers no input at all: nothing is plugged in or switched on, or the system's
// microphone access is off for apps. (A list not read yet is not "none".)
const noInputs = (devices) =>
  Array.isArray(devices) && !devices.some((d) => d && d.kind === 'audioinput');

// The address the phone opens (the QR code): the phone page, the code for this computer and, away
// from the live sync server, which sync server to meet on.
const LIVE_API = 'https://api.sikhitothemax.org';
const phonePageUrl = (page, code, api) => {
  if (!page || !code) return '';
  const where = api && api !== LIVE_API ? `&api=${encodeURIComponent(api)}` : '';
  return `${page}${page.includes('?') ? '&' : '?'}c=${encodeURIComponent(code)}${where}`;
};

module.exports = { isPhoneInput, phoneInputs, namesHidden, noInputs, phonePageUrl, LIVE_API };
