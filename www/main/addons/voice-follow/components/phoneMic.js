// When no microphone was chosen and the system default is a phone-as-webcam app (Iriun,
// DroidCam, ...), listen through another input instead. Those apps send no sound unless the
// phone app is running (Hicksville: every session since Oct 24 on "Iriun Webcam #4", almost
// no sound, no Shabad, while "Wireless Microphone" was plugged in at times).
const PHONE_APP = /iriun|droidcam|epoccam|ivcam|wo mic|audiorelay/i;
const ALIAS = new Set(['default', 'communications']);

// devices: enumerateDevices() output. Returns a deviceId to use, or null to keep the default.
function avoidPhoneDefault(devices) {
  const mics = (devices || []).filter((d) => d.kind === 'audioinput');
  const def = mics.find((d) => d.deviceId === 'default') || mics[0];
  if (!def || !PHONE_APP.test(def.label || '')) return null;
  const other = mics.find((d) => !ALIAS.has(d.deviceId) && d.label && !PHONE_APP.test(d.label));
  return other ? other.deviceId : null;
}

module.exports = { avoidPhoneDefault };
