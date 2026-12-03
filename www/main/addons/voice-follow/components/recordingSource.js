// "Open a recording": Voice Autopilot listens to an audio or video file the sevadaar picked
// instead of the microphone, on this computer only (nothing is uploaded). The file plays
// aloud at normal speed, exactly as a diwan would sound, so the sevadaar can try Autopilot at
// home before a diwan. While a recording is the source, tester recording stands aside (see
// ShadowCollector): a file from someone's disk is never saved or sent as a diwan session.
let cur = null; // { file, name, el, url, ctx, stream, onEnded }

const EVENT = 'vf-recording-source';
const announce = () => {
  try {
    window.dispatchEvent(new CustomEvent(EVENT, { detail: { on: !!cur } }));
  } catch (_) {
    /* no window (unit tests) */
  }
};

// Audio and video the app can play. Anything else is refused before Autopilot starts.
const PLAYABLE = /\.(mp3|m4a|aac|wav|ogg|oga|opus|flac|mp4|m4v|mov|webm|mkv)$/i;
const playable = (name) => PLAYABLE.test(String(name || ''));

const active = () => !!cur;
const name = () => (cur ? cur.name : '');

function close() {
  if (!cur) return;
  const c = cur;
  cur = null;
  try {
    if (c.el) {
      c.el.pause();
      c.el.removeAttribute('src');
      c.el.load();
    }
    if (c.stream) c.stream.getTracks().forEach((t) => t.stop());
    if (c.ctx) c.ctx.close();
    if (c.url) URL.revokeObjectURL(c.url);
  } catch (_) {
    /* already gone */
  }
  announce();
}

// Mark `file` (a File from a file picker) as what Autopilot listens to. Nothing plays until
// the audio pipeline asks for the stream. `onEnded` runs once when the recording finishes.
function arm(file, onEnded) {
  close();
  cur = { file, name: file.name || 'Recording', el: null, url: null, stream: null, onEnded };
  announce();
}

// The recording as a live audio stream, playing from its start. Rejects when the file cannot
// be played.
async function stream() {
  const c = cur;
  if (!c) throw new Error('No recording is open');
  if (!c.el) {
    const el = document.createElement('audio');
    c.url = URL.createObjectURL(c.file); // read from disk as it plays, never loaded whole
    el.src = c.url;
    el.preload = 'auto';
    c.el = el;
    await new Promise((resolve, reject) => {
      el.addEventListener('canplay', resolve, { once: true });
      el.addEventListener('error', () => reject(new Error('RECORDING_UNPLAYABLE')), {
        once: true,
      });
    });
    if (cur !== c) throw new Error('RECORDING_CLOSED');
    el.addEventListener(
      'ended',
      () => {
        if (cur === c && c.onEnded) c.onEnded();
      },
      { once: true },
    );
    // One Web Audio graph: the file feeds Autopilot's stream and the speakers alike, so the
    // sevadaar hears exactly what Autopilot hears. (A media element's own captureStream()
    // goes silent whenever the element is muted.)
    const ctx = new (window.AudioContext || window.webkitAudioContext)();
    c.ctx = ctx;
    const src = ctx.createMediaElementSource(el);
    const dest = ctx.createMediaStreamDestination();
    src.connect(dest);
    // Developer checks set window.vfRecordingSilent so an unattended run plays nothing aloud.
    if (!window.vfRecordingSilent) src.connect(ctx.destination);
    c.stream = dest.stream;
    await el.play();
  }
  return new MediaStream(c.stream.getAudioTracks().map((t) => t.clone()));
}

// Seconds played and the recording's length (0 until known), for the panel.
const progress = () =>
  cur && cur.el
    ? {
        at: cur.el.currentTime || 0,
        length: Number.isFinite(cur.el.duration) ? cur.el.duration : 0,
      }
    : { at: 0, length: 0 };

module.exports = { arm, close, stream, active, name, progress, playable, EVENT };
