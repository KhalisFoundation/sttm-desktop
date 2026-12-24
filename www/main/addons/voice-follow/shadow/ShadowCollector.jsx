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
const v6 = require('../v6/client');
const { REPO: V6_REPO } = require('../v6/model');
const { slots } = require('./slots');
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
const pcm = require('./pcm');
const { openMic } = require('./mic');
const storage = require('./storage');
const { logDir } = require('../engine/session-log');
const { vfAnalytics } = require('../components/vfAnalytics');

// A session records from Start in Voice Autopilot (an engine drives: A/B) or Record on the Search
// tab (the sevadaar drives, both engines listen: A/B/C) until both are off (recording.js), then
// uploads. One folder per session under <userData>/voice-follow/shadow/<id>/:
//   audio-000.wav ...  - what the microphone heard (16 kHz mono WAV), one per SHADOW_SEGMENT_MS
//   human.jsonl        - the sevadaar's own screen changes (the human label; source.js)
//   activity.jsonl     - per second: microphone loudness and letters heard
//   zipformer.jsonl    - what the Zipformer engine showed or would have shown
//   v6.jsonl           - what the v6 engine showed or would have shown (it listens to this
//                        session's microphone stream)
//   events.jsonl       - matches, pauses, audio segment boundaries, who drives the screen
//   score.json         - live agreement totals, rewritten every 30 s
//   session.json       - tester, app version, microphone, start time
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
    let meterCtx = null;
    const start = async () => {
      startingRef.current = true;
      try {
        const stream = await openMic();
        const micName = stream.getAudioTracks()[0]?.label || '';
        if (stopped) {
          stream.getTracks().forEach((t) => t.stop());
          return;
        }
        const t0 = Date.now();
        const id = new Date(t0).toISOString().replace(/[:.]/g, '-');
        const dir = path.join(shadowRoot(), id);
        fs.mkdirSync(dir, { recursive: true });
        const s = { dir, t0, startedAt: t0, stream, recorder: null, seg: 0 };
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
              // Blind A/B: which bundle the tester saw as A and as B (shadow/slots.js).
              slots: slots(),
              // The v6 revision is filled in when its engine is up (the latest on the Hub).
              models: {
                zipformer: speechModelName(),
                v6: { repo: V6_REPO, revision: null },
              },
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
          s.stream = await openMic();
          event({ type: 'mic_restarted', microphone: s.stream.getAudioTracks()[0]?.label || '' });
        };
        // Audio in self-contained segments so finished ones can upload during the service.
        // eslint-disable-next-line no-use-before-define
        const onEnded = () => rotate();
        const startSegment = () => {
          const n = s.seg;
          s.seg += 1; // a failed start never reuses a file name
          const file = path.join(dir, `audio-${String(n).padStart(3, '0')}.wav`);
          // Uncompressed 16 kHz mono WAV, as the team's recorder captures training audio.
          const rec = pcm.record(s.stream, file);
          s.recorder = rec;
          s.recFile = file;
          event({ type: 'audio_segment', file: path.basename(file), rate: rec.rate });
          s.stream.getAudioTracks().forEach((t) => t.addEventListener('ended', onEnded));
          // The v6 engine listens to the same microphone stream (a new one restarts it).
          if (s.v6Stream !== s.stream) {
            s.v6Stream = s.stream;
            v6.start(s.stream).catch((e) => bus.note({ type: 'v6_error', message: e.message }));
          }
        };
        // What the v6 engine shows or would show goes to v6.jsonl; its health to events.jsonl.
        const perf = { ms: [], lag: 0, at: Date.now() };
        s.v6Off = v6.onMessage((msg) => {
          if (sessionRef.current !== s) return;
          if (msg.type === 'card') {
            const c = msg.card;
            if (c.verseId != null) bus.v6({ shabadId: c.shabadId, verseId: c.verseId });
            else bus.v6({ slide: c.chant || true });
          } else if (msg.type === 'hop') {
            perf.ms.push(msg.ms);
            perf.lag = Math.max(perf.lag, msg.lag);
            if (Date.now() - perf.at >= 60000) {
              const ms = perf.ms.sort((a, b) => a - b);
              bus.note({
                type: 'v6_perf',
                windows: ms.length,
                medianMs: ms[Math.floor(ms.length / 2)],
                maxMs: ms[ms.length - 1],
                lagPeak: Math.round(perf.lag * 100) / 100,
              });
              perf.ms = [];
              perf.lag = 0;
              perf.at = Date.now();
            }
          } else if (msg.type === 'ready') {
            bus.note({ type: 'v6_ready', revision: msg.revision });
            try {
              const file = path.join(dir, 'session.json');
              const json = JSON.parse(fs.readFileSync(file, 'utf8'));
              json.models.v6.revision = msg.revision;
              fs.writeFileSync(file, JSON.stringify(json, null, 1));
            } catch (_) {
              /* never disturb the sevadaar */
            }
          } else if (msg.type === 'error') {
            bus.note({ type: 'v6_error', message: msg.message });
          }
        });
        const endSegment = () => {
          if (!s.recorder) return;
          s.recorder.stop();
          s.recorder = null;
          if (s.recFile) uploader.enqueue(dir, path.basename(s.recFile));
        };
        let rotating = false;
        const rotate = async () => {
          if (rotating || stopped) return;
          rotating = true;
          try {
            endSegment();
          } catch (_) {
            /* already stopped */
          }
          try {
            if (!live()) await reacquire();
            if (!stopped) startSegment();
          } catch (e) {
            event({ type: 'mic_error', error: e?.message || String(e) });
          } finally {
            rotating = false;
          }
        };
        // Loudness meter for the activity log (reattached whenever the mic is replaced).
        let analyser = null;
        let meterStream = null;
        const buf = new Float32Array(2048);
        meterCtx = new (window.AudioContext || window.webkitAudioContext)();
        meterTimer = setInterval(() => {
          try {
            if (meterStream !== s.stream) {
              meterStream = s.stream;
              analyser = meterCtx.createAnalyser();
              analyser.fftSize = 2048;
              meterCtx.createMediaStreamSource(s.stream).connect(analyser);
            }
            analyser.getFloatTimeDomainData(buf);
            let sum = 0;
            for (let k = 0; k < buf.length; k += 1) sum += buf[k] * buf[k];
            bus.level(Math.sqrt(sum / buf.length));
          } catch (_) {
            /* meter only; recording carries on */
          }
        }, 250);
        startSegment();
        // A new file every SHADOW_SEGMENT_MS; also check every 20 s that the mic is alive.
        let lastRotate = Date.now();
        segTimer = setInterval(() => {
          if (Date.now() - lastRotate >= SHADOW_SEGMENT_MS || !live()) {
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
      try {
        if (meterCtx) meterCtx.close();
      } catch (_) {
        /* already closed */
      }
      const s = sessionRef.current;
      sessionRef.current = null;
      if (!s) return;
      v6.stop();
      if (s.v6Off) s.v6Off();
      try {
        if (s.recorder) s.recorder.stop();
        s.recorder = null;
      } catch (_) {
        /* already stopped */
      }
      try {
        if (s.stream) s.stream.getTracks().forEach((t) => t.stop());
      } catch (_) {
        /* already gone */
      }
      bus.end();
      if (quitting !== true) uploader.enqueueSession(s.dir);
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
  // against the audio. While v6 drives, a sevadaar's line is where v6 follows on from.
  useEffect(() => {
    const unlisten = source.listenForSevadaar(window);
    const unwatch = source.watchScreen(GlobalState, source.labelOf, (changed, origin) => {
      if (origin !== 'sevadaar') return;
      if (sessionRef.current) bus.human(changed);
      if (bus.driver() !== 'v6') return;
      // The sevadaar's line: v6 follows on from it.
      if (changed.shabadId != null && changed.verseId != null) {
        v6.guide(changed.shabadId, changed.verseId);
      }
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
