// The phone as the microphone, for any phone and any computer ("Phone (scan a code)" in the
// microphone picker).
//
// The phone scans a QR code, opens the phone page (www/phone-mic) in its browser and allows its
// microphone. Its sound then comes straight to this computer over the local network (WebRTC); only
// the short hand-shake that lets the two find each other goes through the sync server, in a room of
// its own (not the Bani Controller's).
//
// Everything that listens (Voice Autopilot, the recorder, the level bar) gets the same steady
// stream from openStream(): the phone's sound is mixed into one output here, so a phone that drops
// and comes back carries on in a running session.
const { API_ENDPOINT } = require('../../../common/constants/api-urls');
const { phonePageUrl, LIVE_API } = require('./phoneInputs');

// Where the app and the phone meet for the hand-shake. Not the live sync server for now: it runs as
// several copies that do not share their rooms or connections, so a code made on one copy is unknown
// to the others and the app and the phone never reach each other (the phone stays on "Looking for
// the computer"). The staging sync server is a single copy and carries the hand-shake; the phone
// page accepts it. Back to the live one when it keeps a connection on one copy.
const STAGE_API = 'https://stgapi.sikhitothemax.org';
const SIGNAL_API = API_ENDPOINT === LIVE_API ? STAGE_API : API_ENDPOINT;

const PHONE_ID = 'phone:web';
const LABEL = 'Phone (scan a code)';
// Where the phone page is served (it must be https: phones only give the microphone to secure pages).
// For now a copy of www/phone-mic in a Khalis Foundation static Space on Hugging Face
// (huggingface.co/spaces/khalisfoundation/sttm-phone-mic); it moves to sikhitothemax.org when the
// feature leaves the experimental release.
const PAGE =
  (process.env.NODE_ENV === 'development' && process.env.STTM_PHONE_MIC_PAGE) ||
  'https://khalisfoundation-sttm-phone-mic.static.hf.space/index.html';
const RETRY_MS = 5000;

// status: 'off' | 'starting' | 'offline' | 'waiting' (code shown, no phone yet) | 'connected'
const state = { status: 'off', url: '' };
const listeners = new Set();
const subscribe = (fn) => {
  listeners.add(fn);
  return () => listeners.delete(fn);
};
const set = (next) => {
  Object.assign(state, next);
  listeners.forEach((fn) => fn());
};

let wanted = false;
let socket = null;
let pc = null;
let retry = null;
// One audio graph for as long as the phone is the chosen microphone.
let ctx = null;
let out = null;
let analyser = null;
let source = null;
let sink = null;

const graph = () => {
  if (!ctx) {
    ctx = new (window.AudioContext || window.webkitAudioContext)();
    out = ctx.createMediaStreamDestination();
    analyser = ctx.createAnalyser();
    analyser.fftSize = 1024;
    analyser.connect(out);
  }
  if (ctx.state === 'suspended') ctx.resume().catch(() => {});
  return ctx;
};

const dropPeer = () => {
  if (source) {
    try {
      source.disconnect();
    } catch (e) {
      /* already gone */
    }
    source = null;
  }
  if (sink) sink.srcObject = null;
  if (pc) {
    pc.onicecandidate = null;
    pc.ontrack = null;
    pc.onconnectionstatechange = null;
    try {
      pc.close();
    } catch (e) {
      /* already closed */
    }
    pc = null;
  }
};

const send = (kind, more) => {
  if (socket) socket.emit('data', { type: 'phone-mic', from: 'app', kind, ...more });
};

const onOffer = async (offer) => {
  dropPeer();
  const peer = new RTCPeerConnection({ iceServers: [] });
  pc = peer;
  peer.onicecandidate = (e) => e.candidate && send('ice', { candidate: e.candidate });
  peer.ontrack = (e) => {
    const stream = e.streams[0] || new MediaStream([e.track]);
    // Chromium only feeds sound from another device into an audio graph while an audio element
    // also holds the stream (it stays silent itself).
    if (!sink) {
      sink = new Audio();
      sink.muted = true;
    }
    sink.srcObject = stream;
    sink.play().catch(() => {});
    graph();
    source = ctx.createMediaStreamSource(stream);
    source.connect(analyser);
  };
  peer.onconnectionstatechange = () => {
    if (pc !== peer) return;
    if (peer.connectionState === 'connected') set({ status: 'connected' });
    if (['failed', 'disconnected', 'closed'].includes(peer.connectionState)) {
      dropPeer();
      if (wanted) set({ status: 'waiting' });
    }
  };
  try {
    await peer.setRemoteDescription(offer);
    const answer = await peer.createAnswer();
    await peer.setLocalDescription(answer);
    if (pc === peer) send('answer', { answer: peer.localDescription });
  } catch (e) {
    // A newer offer may have replaced this one meanwhile: only the current one is taken down.
    if (pc === peer) dropPeer();
  }
};

const onData = (msg) => {
  if (!msg || msg.type !== 'phone-mic' || msg.from !== 'phone' || !wanted) return;
  if (msg.kind === 'offer' && msg.offer) onOffer(msg.offer);
  if (msg.kind === 'ice' && msg.candidate && pc) pc.addIceCandidate(msg.candidate).catch(() => {});
  if (msg.kind === 'bye') {
    dropPeer();
    set({ status: 'waiting' });
  }
};

// This computer's own id with the sync server, as the Bani Controller uses, marked for the microphone
// so the two never share a room.
const hostId = () => {
  try {
    // eslint-disable-next-line global-require
    const id = require('@electron/remote').require('./app').store.get('userId');
    if (id) return `${id}-mic`;
  } catch (e) {
    /* no store: a random id for this run */
  }
  return `mic-${Math.random().toString(36).slice(2, 12)}`;
};

// The code of this computer's room. The sync server gives a new one each time it is asked, so the
// one a phone already knows is kept and used again for as long as the server still has it: that is
// what lets the phone come back without a scan.
const CODE_KEY = 'vf-phone-code';
const roomCode = async () => {
  let saved = '';
  try {
    saved = window.localStorage.getItem(CODE_KEY) || '';
  } catch (e) {
    /* no storage: a new code */
  }
  if (saved) {
    const still = await fetch(`${SIGNAL_API}/sync/join/${encodeURIComponent(saved)}`);
    if (still.ok) return saved;
  }
  const res = await fetch(
    `${SIGNAL_API}/sync/begin/${encodeURIComponent(hostId())}?ts=${Date.now()}`,
  );
  const code = (await res.json()).data.namespaceString;
  try {
    window.localStorage.setItem(CODE_KEY, code);
  } catch (e) {
    /* this run only */
  }
  return code;
};

const loadIo = () =>
  new Promise((resolve, reject) => {
    if (window.io) {
      resolve();
      return;
    }
    const script = document.createElement('script');
    script.src = `${SIGNAL_API}/socket.io/socket.io.js`;
    script.onload = () => resolve();
    script.onerror = () => {
      script.remove();
      reject(new Error('sync server not reachable'));
    };
    document.body.appendChild(script);
  });

const connect = async () => {
  retry = null;
  if (!wanted || socket) return;
  set({ status: state.status === 'offline' ? 'offline' : 'starting' });
  try {
    await loadIo();
    const code = await roomCode();
    if (!wanted || socket) return;
    socket = window.io(`${SIGNAL_API}/${code}`);
    socket.on('data', onData);
    // A phone already on the page offers again when this computer says it is here.
    socket.on('connect', () => send('hello'));
    set({ status: 'waiting', url: phonePageUrl(PAGE, code, SIGNAL_API) });
  } catch (e) {
    if (!wanted) return;
    set({ status: 'offline', url: '' });
    retry = setTimeout(connect, RETRY_MS);
  }
};

// Keep the link up (true) while the phone is the chosen microphone, take it down (false) otherwise.
const want = (on) => {
  if (on === wanted) return;
  wanted = on;
  if (on) {
    connect();
    return;
  }
  if (retry) clearTimeout(retry);
  retry = null;
  send('bye');
  dropPeer();
  if (socket) socket.disconnect();
  socket = null;
  if (ctx) ctx.close().catch(() => {});
  ctx = null;
  out = null;
  analyser = null;
  set({ status: 'off', url: '' });
};

const connected = () => state.status === 'connected';

// Once a phone has connected to this computer, the link is kept up whenever the start screen shows,
// so the same phone only has to open its page again (no scan): it then shows up in the picker by
// itself, like a microphone that was plugged in.
const PAIRED_KEY = 'vf-phone-paired';
const paired = () => {
  try {
    return window.localStorage.getItem(PAIRED_KEY) === '1';
  } catch (e) {
    return false;
  }
};
const markPaired = () => {
  try {
    window.localStorage.setItem(PAIRED_KEY, '1');
  } catch (e) {
    /* this run only */
  }
};

// The phone's sound as a stream of its own for one listener (who may stop it when done). Like an
// unplugged microphone, it throws NotFoundError when no phone is connected.
const openStream = () => {
  if (!connected() || !out) {
    const e = new Error('No phone is connected');
    e.name = 'NotFoundError';
    throw e;
  }
  graph();
  return out.stream.clone();
};

// Loudness of the phone right now, 0..1 (the same scale as the microphone check's level bar).
const level = () => {
  if (!analyser || !connected()) return 0;
  const buf = new Float32Array(analyser.fftSize);
  analyser.getFloatTimeDomainData(buf);
  let peak = 0;
  for (let i = 0; i < buf.length; i += 1) peak = Math.max(peak, Math.abs(buf[i]));
  const db = 20 * Math.log10(peak || 1e-6);
  return Math.max(0, Math.min(1, (db + 60) / 60));
};

module.exports = {
  PHONE_ID,
  LABEL,
  state,
  subscribe,
  want,
  connected,
  paired,
  markPaired,
  openStream,
  level,
};
