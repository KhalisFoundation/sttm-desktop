// Presenter side of the v6 engine: listens to the session's microphone stream at 16 kHz (the
// browser resamples) and sends the audio to the engine process; the engine's messages come back
// to the listeners.
const { ipcRenderer } = require('electron');

const CHANNEL = 'voice-follow:v6';

// Sends 0.1 s chunks of 16 kHz audio.
const WORKLET_SRC = `
class V6Pcm extends AudioWorkletProcessor {
  constructor() { super(); this.c = new Float32Array(1600); this.n = 0; }
  process(inputs) {
    const ch = inputs[0] && inputs[0][0];
    if (ch) {
      for (let i = 0; i < ch.length; i++) {
        this.c[this.n++] = ch[i];
        if (this.n === this.c.length) {
          const out = this.c.slice(0);
          this.port.postMessage(out.buffer, [out.buffer]);
          this.n = 0;
        }
      }
    }
    return true;
  }
}
registerProcessor('v6-pcm', V6Pcm);
`;

const listeners = new Set();
ipcRenderer.on(CHANNEL, (_e, msg) => listeners.forEach((f) => f(msg)));

let running = null; // { ctx, src, node }

// Start the engine on this microphone stream (the shadow session's recording stream).
async function start(stream) {
  stop(); // eslint-disable-line no-use-before-define
  const ctx = new AudioContext({ sampleRate: 16000 });
  const url = URL.createObjectURL(new Blob([WORKLET_SRC], { type: 'application/javascript' }));
  try {
    await ctx.audioWorklet.addModule(url);
  } finally {
    URL.revokeObjectURL(url);
  }
  const node = new AudioWorkletNode(ctx, 'v6-pcm');
  node.port.onmessage = (ev) => {
    ipcRenderer.send(CHANNEL, { type: 'audio', pcm: new Float32Array(ev.data) });
  };
  const src = ctx.createMediaStreamSource(stream);
  src.connect(node);
  running = { ctx, src, node };
  ipcRenderer.send(CHANNEL, { type: 'start' });
}

function stop() {
  if (!running) return;
  const { ctx, src, node } = running;
  running = null;
  src.disconnect();
  node.port.onmessage = null;
  ctx.close().catch(() => {});
  ipcRenderer.send(CHANNEL, { type: 'stop' });
}

// The sevadaar put this verse on screen while v6 drives: v6 follows on from it.
const guide = (shabadId, verseId) =>
  ipcRenderer.send(CHANNEL, { type: 'guide', shabadId, verseId });

// A hold began (Ardas, katha): v6 searches afresh.
const reset = () => ipcRenderer.send(CHANNEL, { type: 'reset' });

// f(msg) for every engine message; returns the unsubscribe function.
function onMessage(f) {
  listeners.add(f);
  return () => listeners.delete(f);
}

module.exports = { start, stop, guide, reset, onMessage, isRunning: () => !!running };
