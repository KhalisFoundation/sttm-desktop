// One listening graph for Voice Autopilot: the chosen input and, when that is a mixer's line-in,
// the laptop's own microphone standing by. core.js decides which of them the models hear, and how
// far a quiet one is raised. The recording is not made from this: it keeps the chosen input as it
// came (shadow/ShadowCollector.jsx), and the microphone beside it once it was used (shadow/standby.js).
//
// Both engines (this panel's and the A/B's second window) listen to the same graph, so they always hear the same source.
// VF_AUTO_INPUT=0 switches it off: the chosen input as it is, as before.
/* eslint-disable no-param-reassign */ // the graph object is filled in as its parts open
const { createCore, PARAMS } = require('./core');
const { micKind } = require('../../../common/mic-check/kind');

const AUDIO = { channelCount: 1, echoCancellation: false, noiseSuppression: false };
const NAME = 'vf-auto-input';

const workletSrc = () => `
const createCore = ${createCore.toString()};
const P = ${JSON.stringify(PARAMS)};
class AutoInput extends AudioWorkletProcessor {
  constructor() {
    super();
    this.core = createCore(sampleRate, P);
    this.hasMic = false;
    this.last = '';
    this.wait = 0;
    this.port.onmessage = (e) => {
      if (e.data.hasMic !== undefined) this.hasMic = e.data.hasMic;
      if (e.data.stay !== undefined) this.core.stayOnLine(e.data.stay);
      this.wait = 0;
    };
  }
  process(inputs, outputs) {
    const out = outputs[0][0];
    if (!out) return true;
    this.core.process(inputs[0], this.hasMic ? inputs[1] : null, out, out.length);
    this.wait -= out.length;
    const s = this.core.state();
    if (s.source !== this.last || this.wait <= 0) {
      this.last = s.source;
      this.wait = sampleRate;
      this.port.postMessage(s);
    }
    return true;
  }
}
registerProcessor('${NAME}', AutoInput);
`;

// The laptop's own microphone among the inputs, for a chosen input that is a cable (a mixer or
// line-in, or a name that says neither). null: nothing to turn to. A USB sound card can carry a
// laptop chip's name (Realtek): that is a cable too.
const NOT_A_CABLE = ['laptop', 'phone', 'webcam', 'bluetooth', 'virtual'];
const builtIn = (d) => micKind(d.label) === 'laptop' && !/usb|line/i.test(d.label);
const standbyFor = (label, devices) => {
  if (!label || builtIn({ label })) return null;
  const kind = micKind(label);
  if (NOT_A_CABLE.includes(kind) && !(kind === 'laptop' && /usb|line/i.test(label))) return null;
  return (
    devices.find(
      (d) =>
        d.kind === 'audioinput' &&
        d.deviceId !== 'default' &&
        d.deviceId !== 'communications' &&
        builtIn(d),
    ) || null
  );
};

const live = (s) => s.getAudioTracks().some((t) => t.readyState === 'live');

const listeners = new Set();
let view = null; // { source, why, stay, gainDb, hotShare, lineDb, micDb, micHotShare, line, mic } while listening
const tell = (next, changed) => {
  view = next;
  listeners.forEach((f) => f(view, changed));
};

let graph = null; // { ctx, node, src, own, micStream, dest, users }
let opening = Promise.resolve();

const close = () => {
  const g = graph;
  graph = null;
  tell(null, false);
  if (!g) return;
  g.node.port.onmessage = null;
  [g.own, g.micStream, g.dest.stream].forEach((s) => s && s.getTracks().forEach((t) => t.stop()));
  g.ctx.close().catch(() => {});
};

// The chosen input into the graph (again after it was unplugged and came back, or changed).
const connectLine = (g, stream) => {
  if (g.src) g.src.disconnect();
  if (g.own) g.own.getTracks().forEach((t) => t.stop());
  g.own = stream.clone();
  g.src = g.ctx.createMediaStreamSource(g.own);
  g.src.connect(g.node, 0, 0);
  const track = stream.getAudioTracks()[0];
  g.line = (track && track.label) || '';
};

const connectMic = async (g) => {
  let found = null;
  try {
    found = standbyFor(g.line, await navigator.mediaDevices.enumerateDevices());
    if (found) {
      g.micStream = await navigator.mediaDevices.getUserMedia({
        audio: { ...AUDIO, deviceId: { exact: found.deviceId } },
      });
    }
  } catch (_) {
    g.micStream = null; // no microphone to turn to: the line-in alone, as before
  }
  if (graph !== g) {
    if (g.micStream) g.micStream.getTracks().forEach((t) => t.stop());
    return;
  }
  if (!g.micStream) return;
  g.mic = found.label;
  g.ctx.createMediaStreamSource(g.micStream).connect(g.node, 0, 1);
  g.node.port.postMessage({ hasMic: true });
  const mine = g.micStream;
  mine.getAudioTracks()[0].addEventListener('ended', () => {
    if (graph === g && g.micStream === mine) g.node.port.postMessage({ hasMic: false });
  });
};

const open = async (stream) => {
  const ctx = new AudioContext();
  const g = { ctx, users: 0, line: '', mic: '' };
  try {
    const url = URL.createObjectURL(new Blob([workletSrc()], { type: 'application/javascript' }));
    try {
      await ctx.audioWorklet.addModule(url);
    } finally {
      URL.revokeObjectURL(url);
    }
    g.node = new AudioWorkletNode(ctx, NAME, {
      numberOfInputs: 2,
      numberOfOutputs: 1,
      outputChannelCount: [1],
    });
    g.dest = new MediaStreamAudioDestinationNode(ctx, { channelCount: 1 });
    g.node.connect(g.dest);
    connectLine(g, stream);
  } catch (e) {
    ctx.close().catch(() => {});
    if (g.own) g.own.getTracks().forEach((t) => t.stop());
    throw e;
  }
  graph = g;
  g.node.port.onmessage = (e) => {
    if (graph !== g) return;
    const changed = !!view && view.source !== e.data.source;
    tell({ ...e.data, line: g.line, mic: g.mic }, changed);
  };
  await connectMic(g);
  return g;
};

// What to listen to instead of `stream` (the chosen input, just opened; its owner still stops it).
// -> { stream, release() }. Anything going wrong here gives the chosen input back as it is.
const listen = (stream) => {
  const plain = { stream, release() {} };
  if (process.env.VF_AUTO_INPUT === '0') return Promise.resolve(plain);
  const next = opening.then(async () => {
    try {
      const track = stream.getAudioTracks()[0];
      if (!graph) await open(stream);
      else {
        const line = (track && track.label) || '';
        if (graph.line !== line || !live(graph.own)) connectLine(graph, stream);
        // (The computer slept: both inputs ended.)
        if (graph.micStream && !live(graph.micStream)) await connectMic(graph);
      }
      const g = graph;
      g.users += 1;
      const mine = g.dest.stream.clone();
      let done = false;
      return {
        stream: mine,
        release() {
          if (done) return;
          done = true;
          mine.getTracks().forEach((t) => t.stop());
          g.users -= 1;
          if (g.users <= 0 && graph === g) close();
        },
      };
    } catch (_) {
      return plain;
    }
  });
  opening = next.catch(() => {});
  return next;
};

// f(view, changed): about once a second while listening, and at once when the source changes.
const subscribe = (f) => {
  listeners.add(f);
  return () => listeners.delete(f);
};

// Stay on the line-in until listening stops (true), or let the app choose again (false).
const stayOnLine = (on) => {
  if (graph) graph.node.port.postMessage({ stay: on });
};

// The laptop's own microphone while it stands by, as it gives it (shadow/standby.js records it), or null.
const micStream = () =>
  graph && graph.micStream && live(graph.micStream) ? graph.micStream : null;

module.exports = {
  listen,
  stayOnLine,
  subscribe,
  view: () => view,
  micStream,
  standbyFor,
  workletSrc,
};
