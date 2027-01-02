// Main window's side of the second model (A/B): sends it the audio the panel's model hears (the same
// graph, input/autoInput.js) for the length of a recording session. It writes its own timeline into
// the session's folder (page.jsx) and never touches the screen.
const { ipcRenderer } = require('electron');
const { watch } = require('./watch');

const CHANNEL = 'voice-follow:second';
const CHUNK = 2048; // as the panel's own worklet

const WORKLET_SRC = `
class SecondPcm extends AudioWorkletProcessor {
  constructor() { super(); this.c = new Float32Array(${CHUNK}); this.n = 0; }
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
registerProcessor('vf-second-pcm', SecondPcm);
`;

const listeners = new Set();
let running = null; // { ctx, src, node, dir }
let overIn = null; // the session it stopped in: it stays off until the next one

const send = (msg) => ipcRenderer.send(CHANNEL, msg);
const tell = (msg) => listeners.forEach((f) => f(msg));

// Ready before a session needs it: the window, its Gurbani index and its model.
const open = (bundle) => send({ type: 'open', bundle });
const close = () => send({ type: 'close' });

function quiet() {
  if (!running) return;
  const { ctx, src, node } = running;
  running = null;
  node.port.onmessage = null;
  if (src) src.disconnect();
  ctx.close().catch(() => {});
}

function stop() {
  watch.arm(null);
  quiet();
  send({ type: 'stop' });
}

function behind(dir) {
  overIn = dir;
  stop();
}

// session: { bundle, file (its timeline's name), dir, t0 }. Called again with a new stream when the
// microphone was opened again.
async function start(stream, session) {
  quiet();
  if (session.dir === overIn) return;
  const ctx = new AudioContext();
  const run = { ctx, src: null, node: { port: {} }, dir: session.dir };
  running = run;
  const url = URL.createObjectURL(new Blob([WORKLET_SRC], { type: 'application/javascript' }));
  try {
    await ctx.audioWorklet.addModule(url);
  } finally {
    URL.revokeObjectURL(url);
  }
  if (running !== run) return; // stopped meanwhile
  open(session.bundle);
  send({ type: 'start', rate: ctx.sampleRate, ...session });
  run.node = new AudioWorkletNode(ctx, 'vf-second-pcm');
  run.node.port.onmessage = (ev) => send({ type: 'audio', pcm: ev.data });
  run.src = ctx.createMediaStreamSource(stream);
  run.src.connect(run.node);
  watch.arm((why) => {
    behind(session.dir);
    tell({ type: 'behind', where: 'main', ...why });
  });
}

ipcRenderer.on(CHANNEL, (_e, msg) => {
  if (msg.type === 'behind') {
    if (!running) return; // the main window saw it first
    behind(running.dir);
  }
  if (msg.type === 'gone') {
    if (running) overIn = running.dir;
    watch.arm(null);
    quiet();
  }
  tell(msg);
});

// f(msg): 'up' (its page), 'ready' (its model), 'listening' (in a session, with the model's name),
// 'behind' (stopped: the computer cannot keep up with
// two models), 'gone' (it crashed). Returns the unsubscribe function.
function onMessage(f) {
  listeners.add(f);
  return () => listeners.delete(f);
}

module.exports = { open, close, start, stop, onMessage };
