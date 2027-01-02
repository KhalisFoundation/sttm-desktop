import React, { useEffect, useRef, useState } from 'react';
import { useStoreState, useStoreActions } from 'easy-peasy';
import { SHADOW_BUILD, SHADOW_SEGMENT_MS } from './config';
import GlobalState from '../../../common/store/GlobalState';

const fs = require('fs');
const os = require('os');
const path = require('path');
const remote = require('@electron/remote');
const bus = require('./bus');
const source = require('./source');
const second = require('../second/client');
const { ab } = require('./ab');
const uploader = require('./uploader');
const hf = require('./hf');
const { HF_TOKEN, VF_FEATURE_VERSION, VF_BUILD_COMMIT } = require('./config');
const recordingAsk = require('./recording');
// Which speech model heard this session (Zipformer v1 unless a developer set VF_SPEECH_MODEL).
function speechModelName() {
  try {
    // eslint-disable-next-line global-require
    return require('../engine/model-choice').current().name;
  } catch (_) {
    return 'unknown';
  }
}
const pcm = require('../../../data-recording/pcm');
const { openMic, onChosenMic, choiceChanged } = require('./mic');
const autoInput = require('../input/autoInput');
const { createStandby } = require('./standby');
const storage = require('./storage');
const { logDir } = require('../engine/session-log');
const { vfAnalytics } = require('../components/vfAnalytics');

// A session records from Start in Voice Autopilot (a model drives, by turns: A/B) or Record on the Search
// tab (the sevadaar drives, both models listen: A/B/C) until both are off (recording.js), then
// uploads. One folder per session under <userData>/voice-follow/shadow/<id>/:
//   audio-000.wav ...  - what the microphone heard (16 kHz mono WAV), one per SHADOW_SEGMENT_MS
//   mic-000.wav ...    - the laptop's own microphone, once it was used instead of a line-in that was too
//                        hot or silent (standby.js)
//   human.jsonl        - the sevadaar's own screen changes (the human label; source.js)
//   activity.jsonl     - per second: microphone loudness, letters heard, and which input the models hear
//   zipformer.jsonl, sidak.jsonl - what each model showed or would have shown (ab.js: one runs in the
//                        panel, the other in the second window on the same audio)
//   <model>-events.jsonl - the second window's own events: when it could listen, how fast it is
//   events.jsonl       - matches, pauses, audio segment boundaries, who drives the screen
//   score.json         - live agreement totals, rewritten every 30 s
//   session.json       - tester, app version, microphone, start time, recorder health
const shadowRoot = () => path.join(logDir(), 'shadow');

// Diagnostics for machines we cannot see: a startup health line (platform, database,
// model, a real database query) and any renderer error go to errors.log, which uploads
// with the tester's data. This is how "it just shows a spinner" on someone's laptop
// becomes a readable cause.
const diag = (line) => {
  try {
    fs.mkdirSync(shadowRoot(), { recursive: true });
    fs.appendFileSync(
      path.join(shadowRoot(), 'errors.log'),
      `${new Date().toISOString()} ${line}\n`,
    );
  } catch (_) {
    /* ignore */
  }
};
if (SHADOW_BUILD && typeof window !== 'undefined' && !window.shadowDiagOn) {
  window.shadowDiagOn = true;
  let count = 0;
  const capped = (line) => {
    count += 1;
    if (count <= 100) diag(line);
  };
  window.addEventListener('error', (e) =>
    capped(`error: ${e.message} @ ${e.filename}:${e.lineno}`),
  );
  window.addEventListener('unhandledrejection', (e) =>
    capped(`unhandled: ${(e.reason && (e.reason.stack || e.reason.message)) || e.reason}`),
  );
  const health = (tag) => {
    try {
      const ud = remote.app.getPath('userData');
      const db = path.join(ud, 'sttmdesktop-evergreen-v2.realm');
      const size = fs.existsSync(db) ? fs.statSync(db).size : 0;
      // eslint-disable-next-line global-require
      const model = require('../engine/model-manager').isReady();
      diag(
        `${tag}: ${process.platform} ${os.arch()} app ${remote.app.getVersion()} electron ${process.versions.electron} ` +
          `cpus ${os.cpus().length} (${(os.cpus()[0] || {}).model || '?'} ${(os.cpus()[0] || {}).speed || 0}MHz) ` +
          `mem ${Math.round(os.totalmem() / 1e9)}GB db ${size} bytes ` +
          `isDbDownloaded=${localStorage.getItem('isDbDownloaded')} model=${model}`,
      );
      if (!size) diag(`${tag} db query: skipped, database not downloaded yet`);
      else
        // eslint-disable-next-line global-require
        Promise.resolve(require('../../../banidb').loadShabad(2776))
          .then((v) =>
            diag(`${tag} db query: ok (${v && v.length != null ? v.length : typeof v} lines)`),
          )
          .catch((e) => diag(`${tag} db query: FAILED ${(e && e.message) || e}`));
    } catch (e) {
      diag(`${tag} check failed: ${(e && e.message) || e}`);
    }
  };
  setTimeout(() => health('startup'), 15000);
  setTimeout(() => health('after 3 min'), 180000);
}

// Test hook, never set for testers: launched with VF_TEST_WAV=<audio file>, that file
// replaces the microphone (silently) for both the recorder and hidden Voice-Follow, so an
// end-to-end run can be scripted without playing kirtan aloud. One shared playback, so
// everything hears the same timeline.
if (process.env.VF_TEST_WAV && navigator.mediaDevices) {
  const real = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
  let shared = null;
  navigator.mediaDevices.getUserMedia = async (c) => {
    if (!c || !c.audio) return real(c);
    if (!shared) {
      shared = (async () => {
        const ctx = new AudioContext();
        const raw = fs.readFileSync(process.env.VF_TEST_WAV);
        const data = raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength);
        const src = ctx.createBufferSource();
        src.buffer = await ctx.decodeAudioData(data);
        const dest = ctx.createMediaStreamDestination();
        src.connect(dest);
        src.start();
        // Keep the fake microphone producing (silent) frames after the file ends, as a
        // real microphone would; otherwise the recorder gets nothing to write.
        const silence = ctx.createConstantSource();
        silence.offset.value = 0;
        silence.connect(dest);
        silence.start();
        return dest.stream;
      })();
    }
    // A fresh clone per caller, as a real microphone gives a fresh stream per request:
    // a session stopping its tracks must not silence the next session's.
    return (await shared).clone();
  };
}

// The screen state that names what is being shown.

// The registration is a user setting, and settings become body class names at startup,
// so it is stored URL-encoded (no spaces). Older installs stored plain JSON.
// Where this laptop is, for the team to tell the Gurdwara from the data when the name was
// left blank: computer name, user, OS, time zone, locale, and the public IP (city level),
// looked up once per run.
const machineName = () => {
  try {
    return os.hostname().replace(/\.local$/i, '') || 'laptop';
  } catch (_) {
    return 'laptop';
  }
};
const publicIpRef = { value: null, asked: false };
const lookupPublicIp = () => {
  if (publicIpRef.asked) return;
  publicIpRef.asked = true;
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), 4000);
  fetch('https://api.ipify.org?format=json', { signal: ctl.signal })
    .then((r) => r.json())
    .then((j) => {
      publicIpRef.value = (j && j.ip) || null;
    })
    .catch(() => {})
    .finally(() => clearTimeout(timer));
};
const machineFacts = () => {
  let user = '';
  try {
    user = os.userInfo().username;
  } catch (_) {
    user = '';
  }
  return {
    host: machineName(),
    user,
    os: `${process.platform} ${os.release()}`,
    cpus: os.cpus().length,
    cpuModel: (os.cpus()[0] || {}).model || '',
    cpuMhz: (os.cpus()[0] || {}).speed || 0,
    timezone: Intl.DateTimeFormat().resolvedOptions().timeZone || '',
    locale: navigator.language || '',
    publicIp: publicIpRef.value,
  };
};

const readTester = (raw) => {
  if (!raw) return {};
  try {
    return JSON.parse(decodeURIComponent(raw));
  } catch (_) {
    try {
      return JSON.parse(raw);
    } catch (__) {
      return {};
    }
  }
};
const packTester = (t) => encodeURIComponent(JSON.stringify(t));
// How complete the recording is (data-recording/pcm.js health), kept in session.json so a
// session can be judged, or left out of training data, without listening to it. Rewritten at
// every segment. autoGainControl is what the browser really applied to this microphone.
const writeRecorderHealth = (s) => {
  try {
    const file = path.join(s.dir, 'session.json');
    const json = JSON.parse(fs.readFileSync(file, 'utf8'));
    const track = s.stream.getAudioTracks()[0];
    json.recorder = {
      kind: 'worklet',
      segments: s.seg,
      reopened: s.reopened, // times it stalled and was replaced; the numbers below are since then
      ...s.rec.health(),
      autoGainControl: track?.getSettings ? (track.getSettings().autoGainControl ?? null) : null,
    };
    fs.writeFileSync(file, JSON.stringify(json, null, 1));
  } catch (_) {
    /* never disturb the sevadaar */
  }
};

// Bump when the first-launch notice changes in substance, so every tester reads it again once.
const NOTICE_VERSION = 2;

// What is recorded, on the first-launch card.
const Notice = () => (
  <div className="shadow-notice-text">
    <p>This test version of STTM records, to make Voice Autopilot better:</p>
    <ul>
      <li>
        the microphone, from when you press <b>Start</b> in Voice Autopilot or <b>Record</b> on the
        Search tab, until you press Stop
      </li>
      <li>what is on screen, and what Voice Autopilot heard and would have shown</li>
      <li>your name, Gurdwara, the computer&apos;s details and approximate location</li>
    </ul>
    <p>Recordings are sent to Khalis Foundation&apos;s secure storage.</p>
  </div>
);

const ShadowCollector = () => {
  const nav = useStoreState((state) => state.navigator);
  const { shadowTester, shadowNotice, hfToken, voiceFollowEnabled, statistics, dataRecording } =
    useStoreState((state) => state.userSettings);
  // Anonymous usage events (vfAnalytics.js) honour STTM's "Collect statistics" setting.
  vfAnalytics.setAllowed(statistics);
  const { setShadowTester, setShadowNotice } = useStoreActions((actions) => actions.userSettings);
  // The Hugging Face write token: baked in at build (VF_HF_TOKEN), or a saved setting.
  const hfTokenRef = useRef('');
  hfTokenRef.current = (hfToken || '').trim() || (HF_TOKEN.startsWith('__') ? '' : HF_TOKEN);
  const tester = readTester(shadowTester);
  const [name, setName] = useState(tester.name || '');
  const [gurdwara, setGurdwara] = useState(tester.gurdwara || '');
  const sessionRef = useRef(null);
  const [asked, setAsked] = useState(recordingAsk.state());
  const [restarts, setRestarts] = useState(0);
  const startingRef = useRef(false); // waiting for the microphone (e.g. the permission prompt)
  useEffect(() => recordingAsk.subscribe(setAsked), []);
  // The recording moves to the microphone chosen for Voice Autopilot when the choice changes.
  useEffect(() => {
    const followMic = () => {
      if (sessionRef.current?.followMic) sessionRef.current.followMic();
    };
    window.addEventListener('vf-mic-chosen', followMic);
    return () => window.removeEventListener('vf-mic-chosen', followMic);
  }, []);

  // STTM Data recording (launchpad/RecordingControls.jsx) has the microphone instead.
  const enabled = SHADOW_BUILD && dataRecording !== true;
  // Without a registration the sessions group under the computer's name.
  const registered = !!tester.name;
  const logTester = registered
    ? tester
    : { name: '', gurdwara: tester.gurdwara || machineName(), id: `pc-${machineName()}` };
  useEffect(() => {
    if (enabled) lookupPublicIp();
  }, [enabled]);

  // The uploader runs from the moment the app opens, so a session left on disk by a crash or a
  // killed app is sent even if the sevadaar never records again.
  useEffect(() => {
    if (!enabled) return undefined;
    uploader.start(shadowRoot(), logTester, {
      audio: true,
      hfOn: () => !!hfTokenRef.current,
      log: diag,
    });
    hf.start(shadowRoot(), () => hfTokenRef.current, diag);
    return () => {
      uploader.stop();
      hf.stop();
    };
  }, [enabled]);

  // An older install stored the registration as plain JSON (with spaces): re-save it packed.
  useEffect(() => {
    if (tester.name && shadowTester && /\s/.test(shadowTester)) setShadowTester(packTester(tester));
  }, [shadowTester]);
  const wanted = asked.autopilot || asked.search;
  // A full disk refuses a new session (storage.js); the ask stays, so a later Start tries again.
  const [diskFull, setDiskFull] = useState(false);
  useEffect(() => {
    if (!wanted) {
      setDiskFull(false);
      return;
    }
    if (!sessionRef.current && !storage.canStart(shadowRoot())) {
      diag('storage: disk nearly full, not starting a recording');
      setDiskFull(true);
    }
  }, [wanted]);
  const recording = enabled && wanted && !diskFull;
  const startedByRef = useRef('');
  if (recording && !sessionRef.current)
    startedByRef.current = asked.autopilot ? 'autopilot' : 'search';

  useEffect(() => {
    if (!recording) return undefined;
    let stopped = false;
    let segTimer = null;
    let meterTimer = null;
    const start = async () => {
      startingRef.current = true;
      try {
        const stream = await openMic();
        const micName = stream.getAudioTracks()[0]?.label || '';
        if (stopped) {
          stream.getTracks().forEach((t) => t.stop());
          return;
        }
        // The panel's model is being changed: the recording begins with the new one.
        if (ab().state().changing) await ab().settled();
        if (stopped) {
          stream.getTracks().forEach((t) => t.stop());
          return;
        }
        // One recorder for the whole session, on the audio thread: a busy page makes its chunks
        // wait instead of repeating or losing sound. The loudness meter reads the same chunks.
        let level = 0;
        let levelAt = 0;
        const openRecorder = (from) =>
          pcm.open(from, {
            onChunk: (x) => {
              let sum = 0;
              for (let k = 0; k < x.length; k += 1) sum += x[k] * x[k];
              level = Math.sqrt(sum / x.length) / 32768;
              levelAt = Date.now();
            },
          });
        let rec = null;
        try {
          rec = await openRecorder(stream);
        } catch (e) {
          stream.getTracks().forEach((t) => t.stop());
          throw e;
        }
        if (stopped) {
          rec.close();
          stream.getTracks().forEach((t) => t.stop());
          return;
        }
        const main = ab().main(); // the model in the panel, for the whole recording
        bus.setPanel(main);
        const t0 = Date.now();
        const id = new Date(t0).toISOString().replace(/[:.]/g, '-');
        const dir = path.join(shadowRoot(), id);
        fs.mkdirSync(dir, { recursive: true });
        const s = { dir, t0, startedAt: t0, stream, rec, recording: false, reopened: 0, seg: 0 };
        sessionRef.current = s;
        startingRef.current = false;
        const machine = machineFacts();
        fs.writeFileSync(
          path.join(dir, 'session.json'),
          JSON.stringify(
            {
              id,
              tester: logTester,
              machine,
              audio: true,
              startedAt: new Date(t0).toISOString(),
              app: remote.app.getVersion(),
              build: `vf-${VF_FEATURE_VERSION}`,
              feature: {
                version: VF_FEATURE_VERSION,
                commit: VF_BUILD_COMMIT.startsWith('__') ? 'dev' : VF_BUILD_COMMIT,
                speechModel: speechModelName(),
              },
              platform: process.platform,
              microphone: micName,
              startedBy: startedByRef.current,
              // The model in the panel by the name of what really ran (Zipformer v1 may be its
              // streaming export); the second window's is filled in when it is up. Why there is none:
              // `ab`.
              panel: main,
              models: { [main]: speechModelName() },
              ab: ab().state(),
            },
            null,
            1,
          ),
        );
        bus.begin(dir, t0);
        bus.note({ type: 'session_start', reason: startedByRef.current });
        if (!bus.driver()) bus.human(source.labelOf(nav));
        const event = (obj) => {
          try {
            fs.appendFileSync(
              path.join(dir, 'events.jsonl'),
              `${JSON.stringify({ t: (Date.now() - t0) / 1000, ...obj })}\n`,
            );
          } catch (_) {
            /* never disturb the sevadaar */
          }
        };
        // The microphone stream ends when the computer sleeps, the input device changes or
        // the mic is taken away; get a fresh one whenever that happens.
        const live = () => s.stream.getAudioTracks().some((t) => t.readyState === 'live');
        const reacquire = async () => {
          try {
            s.stream.getTracks().forEach((t) => t.stop());
          } catch (_) {
            /* already gone */
          }
          const next = await openMic();
          if (stopped) {
            next.getTracks().forEach((t) => t.stop());
            return;
          }
          s.stream = next;
          s.rec.setStream(next);
          event({ type: 'mic_restarted', microphone: s.stream.getAudioTracks()[0]?.label || '' });
        };
        // Audio in self-contained segments so finished ones can upload during the service.
        // eslint-disable-next-line no-use-before-define
        const onEnded = () => rotate();
        // The A/B's other model listens to the same input as the panel (input/autoInput.js; a new
        // microphone stream restarts it). The file keeps the chosen input as it came.
        const listenSecond = () => {
          const bundle = ab().second();
          if (!bundle || s.secondStream === s.stream) return;
          s.secondStream = s.stream;
          autoInput
            .listen(s.stream)
            .then((heard) => {
              const before = s.heard;
              s.heard = heard;
              if (before) before.release();
              if (sessionRef.current !== s) {
                heard.release();
                return undefined;
              }
              return second.start(heard.stream, { bundle, file: bundle, dir, t0 });
            })
            .catch((e) => bus.note({ type: 'second_error', message: e.message }));
        };
        const startSegment = () => {
          const n = s.seg;
          s.seg += 1; // a failed start never reuses a file name
          const file = path.join(dir, `audio-${String(n).padStart(3, '0')}.wav`);
          // Uncompressed 16 kHz mono WAV, as the team's recorder captures training audio.
          // Segments follow on without a gap: the recorder only moves to the next file.
          s.rec.begin(file);
          s.recording = true;
          s.recFile = file;
          event({ type: 'audio_segment', file: path.basename(file), rate: s.rec.rate });
          s.stream.getAudioTracks().forEach((t) => t.addEventListener('ended', onEnded));
          listenSecond();
        };
        const secondOff = second.onMessage((msg) => {
          if (sessionRef.current !== s) return;
          bus.note({ ...msg, type: `second_${msg.type}` });
          if (msg.type === 'behind') ab().behind();
        });
        // Its model is known (a recording may begin before the second window is up).
        const nameSecond = second.onMessage((msg) => {
          const bundle = ab().second();
          if (sessionRef.current !== s || msg.type !== 'listening' || !bundle) return;
          try {
            const file = path.join(dir, 'session.json');
            const json = JSON.parse(fs.readFileSync(file, 'utf8'));
            json.models[bundle] = msg.model;
            json.ab = ab().state();
            fs.writeFileSync(file, JSON.stringify(json, null, 1));
          } catch (_) {
            /* never disturb the sevadaar */
          }
        });
        // The app had just opened: the second model joins once the A/B is ready.
        const abOff = ab().subscribe(() => {
          if (sessionRef.current === s && s.recording) listenSecond();
        });
        s.standby = createStandby({
          dir,
          input: autoInput,
          open: pcm.open,
          event,
          done: (file) => uploader.enqueue(dir, file),
        });
        const inputOff = autoInput.subscribe(bus.input);
        s.off = () => [secondOff, nameSecond, abOff, inputOff].forEach((f) => f());
        const endSegment = () => {
          if (!s.recording) return;
          s.recording = false;
          const done = s.recFile && path.basename(s.recFile);
          s.rec.end().then(() => {
            if (done) uploader.enqueue(dir, done);
          });
          writeRecorderHealth(s);
        };
        // The microphone is live but no sound arrives (the audio context stopped, e.g. after sleep
        // or an audio output failure): replace the recorder, or every later file would be empty.
        let stalled = false;
        const reopen = async () => {
          await reacquire();
          const fresh = await openRecorder(s.stream);
          if (stopped) {
            fresh.close();
            s.stream.getTracks().forEach((t) => t.stop());
            return;
          }
          s.rec.close();
          s.rec = fresh;
          s.reopened += 1;
          stalled = false;
          event({ type: 'recorder_reopened' });
        };
        let rotating = false;
        // Set by followMic only: a chosen microphone that is missing (recording fell back to the
        // default) must not reopen the microphone at every segment.
        let moveMic = false;
        const rotate = async () => {
          if (rotating || stopped) return;
          rotating = true;
          const move = moveMic;
          moveMic = false;
          try {
            endSegment();
            s.standby.rotate();
          } catch (_) {
            /* already stopped */
          }
          try {
            if (stalled) await reopen();
            else if (!live() || move) await reacquire();
            if (!stopped) startSegment();
          } catch (e) {
            event({ type: 'mic_error', error: e?.message || String(e) });
          } finally {
            rotating = false;
          }
          if (moveMic) rotate(); // the choice changed while this was under way
        };
        s.followMic = () => {
          if (onChosenMic(s.stream) && !rotating) return;
          moveMic = true;
          rotate();
        };
        // Loudness for the activity log, from the recorder's latest chunk; no chunks lately
        // (the microphone died) is silence.
        meterTimer = setInterval(() => bus.level(Date.now() - levelAt < 2000 ? level : 0), 250);
        startSegment();
        if (choiceChanged(s.stream)) s.followMic(); // picked while the session was still opening
        // A new file every SHADOW_SEGMENT_MS; also check every 20 s that the mic is alive.
        let lastRotate = Date.now();
        let seenAt = 0;
        segTimer = setInterval(() => {
          if (levelAt === seenAt) stalled = true; // not one chunk since the last check
          seenAt = levelAt;
          if (Date.now() - lastRotate >= SHADOW_SEGMENT_MS || !live() || stalled) {
            lastRotate = Date.now();
            rotate();
          }
        }, 20000);
      } catch (e) {
        startingRef.current = false;
        try {
          fs.mkdirSync(shadowRoot(), { recursive: true });
          fs.appendFileSync(
            path.join(shadowRoot(), 'errors.log'),
            `${new Date().toISOString()} ${e?.message || e}\n`,
          );
        } catch (_) {
          /* ignore */
        }
      }
    };
    start();
    // quitting: the main process uploads what is left (app.js will-quit), so the dying
    // page must not race it over uploaded.json.
    const stop = (quitting) => {
      stopped = true;
      clearInterval(segTimer);
      clearInterval(meterTimer);
      const s = sessionRef.current;
      sessionRef.current = null;
      if (!s) return;
      second.stop();
      if (s.off) s.off();
      if (s.heard) s.heard.release();
      const written = [];
      try {
        writeRecorderHealth(s);
        s.recording = false;
        written.push(s.rec.close());
        if (s.standby) written.push(s.standby.stop());
      } catch (_) {
        /* already stopped */
      }
      try {
        if (s.stream) s.stream.getTracks().forEach((t) => t.stop());
      } catch (_) {
        /* already gone */
      }
      bus.end();
      // Upload once the last audio files are fully on disk.
      if (quitting !== true) Promise.all(written).then(() => uploader.enqueueSession(s.dir));
    };
    const onUnload = () => stop(true);
    window.addEventListener('beforeunload', onUnload);
    uploader.start(shadowRoot(), logTester, { audio: true });
    return () => {
      window.removeEventListener('beforeunload', onUnload);
      stop(false);
    };
    // Once per Start/Record until Stop (or a watchdog restart).
  }, [recording, restarts]);

  // A running session stops when the disk gets too full (storage.js).
  useEffect(() => {
    if (!recording) return undefined;
    const timer = setInterval(() => {
      if (storage.mustStop(shadowRoot())) {
        bus.note({ type: 'session_stop', reason: 'disk_low' });
        setDiskFull(true);
      }
    }, 20000);
    return () => clearInterval(timer);
  }, [recording]);

  // Watchdog: between Start and Stop, recording must be on. If it ever stopped, note
  // it and start again.
  useEffect(() => {
    if (!recording) return undefined;
    const timer = setInterval(() => {
      if (sessionRef.current || startingRef.current) return;
      try {
        fs.mkdirSync(shadowRoot(), { recursive: true });
        fs.appendFileSync(
          path.join(shadowRoot(), 'errors.log'),
          `${new Date().toISOString()} recording was not running; restarted\n`,
        );
      } catch (_) {
        /* ignore */
      }
      setRestarts((n) => n + 1);
    }, 60000);
    return () => clearInterval(timer);
  }, [recording]);

  // The sevadaar's own screen changes (source.js tells them from Voice Autopilot's), timestamped
  // against the audio.
  useEffect(() => {
    const unlisten = source.listenForSevadaar(window);
    const unwatch = source.watchScreen(GlobalState, source.labelOf, (changed, origin) => {
      if (origin === 'sevadaar' && sessionRef.current) bus.human(changed);
    });
    return () => {
      unlisten();
      unwatch();
    };
  }, []);

  // First launch (and once more whenever NOTICE_VERSION is bumped): what is recorded, and the
  // tester's name and Gurdwara, which group the sessions (blank: the computer's name does).
  const noticeSeen = Number(shadowNotice) >= NOTICE_VERSION;
  const cardShown = enabled && !noticeSeen;
  const cardShownRef = useRef(cardShown);
  cardShownRef.current = cardShown;
  // The card was open when STTM closed: neither answer was given.
  useEffect(() => {
    const onUnload = () => {
      if (cardShownRef.current) {
        vfAnalytics.once('recording_choice', 'vf_recording_choice', { label: 'dismissed' });
      }
    };
    window.addEventListener('beforeunload', onUnload);
    return () => window.removeEventListener('beforeunload', onUnload);
  }, []);
  // Voice Autopilot on or off (Settings, which also shows/hides the Autopilot tab): the state
  // once per launch as a baseline, then each change.
  const autopilotOn = voiceFollowEnabled !== false || !SHADOW_BUILD;
  const autopilotOnRef = useRef(null);
  useEffect(() => {
    const onOff = autopilotOn ? 'on' : 'off';
    if (autopilotOnRef.current === null) {
      vfAnalytics.once('autopilot_state', 'vf_autopilot_state', { label: onOff });
    } else if (autopilotOnRef.current !== autopilotOn) {
      vfAnalytics.track('vf_autopilot_setting', { label: onOff });
    }
    autopilotOnRef.current = autopilotOn;
  }, [autopilotOn]);
  if (!cardShown) return null;

  return (
    <div className="shadow-consent">
      <div className="shadow-consent-card" role="dialog" aria-labelledby="shadow-consent-title">
        <div className="shadow-consent-icon" aria-hidden="true">
          <i className="fa fa-microphone" />
        </div>
        <h2 id="shadow-consent-title">This test version records audio</h2>
        <Notice />
        {!registered && (
          <>
            <label htmlFor="shadow-name">
              Your name
              <input
                id="shadow-name"
                className="disable-kb-shortcuts"
                value={name}
                onChange={(e) => setName(e.target.value)}
              />
            </label>
            <label htmlFor="shadow-gurdwara">
              Gurdwara (optional)
              <input
                id="shadow-gurdwara"
                className="disable-kb-shortcuts"
                value={gurdwara}
                onChange={(e) => setGurdwara(e.target.value)}
              />
            </label>
          </>
        )}
        <div className="shadow-consent-actions">
          <button
            type="button"
            className="shadow-consent-yes"
            onClick={() => {
              if (!registered && name.trim()) {
                setShadowTester(
                  packTester({
                    name: name.trim(),
                    // Blank Gurdwara: the computer name stands in, so sessions still group.
                    gurdwara: gurdwara.trim() || machineName(),
                    id: `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`,
                  }),
                );
              }
              vfAnalytics.once('recording_choice', 'vf_recording_choice', {
                label: 'registered',
              });
              setShadowNotice(NOTICE_VERSION);
            }}
          >
            OK
          </button>
        </div>
      </div>
    </div>
  );
};

export default ShadowCollector;
