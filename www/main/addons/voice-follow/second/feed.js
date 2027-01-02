// The second window's microphone: chunks the main window heard (client.js), handed to the harness as
// they are (VoiceFollow.jsx startAudio), so both models get the same samples. Off (null) in the main
// window, which opens a real microphone.
let feed = null;
let second = false; // this is the second window (page.jsx)

function open(rate, label) {
  let node = null;
  feed = {
    stream: { getTracks: () => [], getAudioTracks: () => [{ label }] },
    release: () => {},
    ctx: { sampleRate: rate, close: () => {} },
    // One listener at a time, as a run has one microphone; a run that ended hears nothing more.
    node: () => {
      const own = { port: { onmessage: null } };
      own.disconnect = () => {
        if (node === own) node = null;
      };
      node = own;
      return own;
    },
    push: (data) => {
      if (node && node.port.onmessage) node.port.onmessage({ data });
    },
  };
}
const close = () => {
  feed = null;
};
const current = () => feed;
const markSecond = () => {
  second = true;
};
const isSecond = () => second;

module.exports = { open, close, current, markSecond, isSecond };
