// When no microphone was chosen and the system default is a phone-as-webcam app (Iriun,
// DroidCam, ...) that is sending no sound, listen through another input instead. Those apps send
// silence unless the phone app is running (Hicksville: every session since Oct 24 on "Iriun
// Webcam #4", nothing heard, no Shabad, while "Wireless Microphone" was plugged in at times).
// A phone app that does send sound (Plainview, Nov 9) is kept.
const PHONE_APP = /iriun|droidcam|epoccam|ivcam|wo mic|audiorelay/i;
const ALIAS = new Set(['default', 'communications']);

// devices: enumerateDevices() output. Returns another input's deviceId when the default is a
// phone app, or null to keep the default.
function avoidPhoneDefault(devices) {
  const mics = (devices || []).filter((d) => d.kind === 'audioinput');
  const def = mics.find((d) => d.deviceId === 'default') || mics[0];
  if (!def || !PHONE_APP.test(def.label || '')) return null;
  const other = mics.find((d) => !ALIAS.has(d.deviceId) && d.label && !PHONE_APP.test(d.label));
  return other ? other.deviceId : null;
}

const maxAbs = (buf) => buf.reduce((m, v) => Math.max(m, Math.abs(v)), 0);
const wait = (ms) =>
  new Promise((r) => {
    setTimeout(r, ms);
  });

// Listens to the default input (or deviceId) for ms; true only when nothing at all came through (a phone app
// that is not running). Any error counts as not silent, so the default is kept.
async function defaultIsSilent(ms = 1000, deviceId = null) {
  let stream;
  let ctx;
  try {
    stream = await navigator.mediaDevices.getUserMedia({
      audio: deviceId ? { deviceId: { exact: deviceId } } : true,
    });
    ctx = new AudioContext();
    const an = ctx.createAnalyser();
    ctx.createMediaStreamSource(stream).connect(an);
    const buf = new Float32Array(an.fftSize);
    let peak = 0;
    const end = Date.now() + ms;
    while (Date.now() < end) {
      // eslint-disable-next-line no-await-in-loop
      await wait(50);
      an.getFloatTimeDomainData(buf);
      peak = Math.max(peak, maxAbs(buf));
    }
    return peak < 0.0001;
  } catch (_) {
    return false;
  } finally {
    if (stream) stream.getTracks().forEach((t) => t.stop());
    if (ctx) ctx.close().catch(() => {});
  }
}

module.exports = { avoidPhoneDefault, defaultIsSilent };
