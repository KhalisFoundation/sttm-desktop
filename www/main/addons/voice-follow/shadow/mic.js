// The microphone the shadow recorder, its loudness meter and the pre-roll ear listen to: the
// one chosen for Voice Autopilot on its start screen (VoiceFollow.jsx MIC_PREF_KEY), so the
// audio saved and the level logged are what Voice Autopilot hears. Before this, they opened
// the system default, and on computers whose default is a silent virtual device (NDI Webcam
// Audio, Iriun Webcam, Splashtop Remote Sound) every session uploaded silence and logged
// level 0 while Voice Autopilot heard the room through the chosen input. No choice, or the
// chosen device gone: the system default, as before.
const MIC_PREF_KEY = 'vf-mic-device';
const AUDIO = { channelCount: 1, echoCancellation: false, noiseSuppression: false };

const chosenMicId = () => {
  try {
    return window.localStorage.getItem(MIC_PREF_KEY) || '';
  } catch (e) {
    return '';
  }
};

// The start screen's "Phone (scan a code)" choice (components/phoneLink.js): not a system input.
const PHONE_ID = 'phone:web';

// Which choice each open stream really came from ('' = the system default, also when the chosen
// one was missing), so the collector can tell when it is not on Voice Autopilot's microphone.
const openedAs = new WeakMap();
const opened = (stream, id, choice) => {
  openedAs.set(stream, { id, choice });
  return stream;
};
const onChosenMic = (stream) => openedAs.get(stream)?.id === chosenMicId();
// Another microphone has been picked since this stream was opened. Not the same as being off the
// chosen one: with the choice missing, Voice Autopilot is on the system default too.
const choiceChanged = (stream) => openedAs.get(stream)?.choice !== chosenMicId();

async function openMic() {
  const wanted = chosenMicId();
  if (wanted === PHONE_ID) {
    try {
      // eslint-disable-next-line global-require
      return opened(require('../components/phoneLink').openStream(), wanted, wanted);
    } catch (e) {
      // No phone connected right now: the system default, as for an unplugged microphone.
      return opened(await navigator.mediaDevices.getUserMedia({ audio: AUDIO }), '', wanted);
    }
  }
  if (wanted) {
    try {
      return opened(
        await navigator.mediaDevices.getUserMedia({
          audio: { ...AUDIO, deviceId: { exact: wanted } },
        }),
        wanted,
        wanted,
      );
    } catch (e) {
      const gone = e && (e.name === 'OverconstrainedError' || e.name === 'NotFoundError');
      if (!gone) throw e;
    }
  }
  return opened(await navigator.mediaDevices.getUserMedia({ audio: AUDIO }), '', wanted);
}

// The name of the microphone Voice Autopilot uses, without opening it (for a usage log with
// recording off). Names are only known once the app has had microphone permission; '' if not.
async function micLabel() {
  const wanted = chosenMicId();
  if (wanted === PHONE_ID) return 'Phone (scan a code)';
  try {
    const inputs = (await navigator.mediaDevices.enumerateDevices()).filter(
      (d) => d.kind === 'audioinput',
    );
    const d =
      (wanted && inputs.find((x) => x.deviceId === wanted)) ||
      inputs.find((x) => x.deviceId === 'default') ||
      inputs[0];
    return (d && d.label) || '';
  } catch (e) {
    return '';
  }
}

module.exports = { openMic, onChosenMic, choiceChanged, micLabel, chosenMicId, MIC_PREF_KEY };
