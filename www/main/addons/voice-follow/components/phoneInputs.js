// Which inputs are a phone used as the microphone (an iPhone near a Mac).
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

module.exports = { isPhoneInput, phoneInputs, namesHidden };
