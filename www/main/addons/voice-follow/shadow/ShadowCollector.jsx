import React, { useEffect, useRef, useState } from 'react';
import { useStoreState, useStoreActions } from 'easy-peasy';
import { SHADOW_BUILD, SHADOW_SEGMENT_MS, SHADOW_DISCARD_COOLDOWN_MS } from './config';
import { ShortNotice } from './RecordingNotice';

const fs = require('fs');
const os = require('os');
const path = require('path');
const remote = require('@electron/remote');
const bus = require('./bus');
const uploader = require('./uploader');
const hf = require('./hf');
const { HF_TOKEN, VF_FEATURE_VERSION, VF_BUILD_COMMIT } = require('./config');

// Which speech model heard this session ('karanbir' unless a developer set VF_SPEECH_MODEL).
function speechModelName() {
  try {
    // eslint-disable-next-line global-require
    return require('../engine/model-choice').current().name;
  } catch (_) {
    return 'unknown';
  }
}
const service = require('./service');
const listener = require('./listener');
const pcm = require('../../../data-recording/pcm');
const { openMic, micLabel, onChosenMic, choiceChanged } = require('./mic');
const storage = require('./storage');
const { logDir } = require('../engine/session-log');
const { vfAnalytics } = require('../components/vfAnalytics');

// One folder per app session under <userData>/voice-follow/shadow/<id>/:
//   audio-000.wav ...  - what the microphone heard (16 kHz mono WAV), one per SHADOW_SEGMENT_MS
//   audio-pre.wav      - up to 2 min from before the session started (listener.js)
//   human.jsonl        - what the sevadaar put on screen (the human label)
//   activity.jsonl     - per second: microphone loudness and letters heard
//   system.jsonl       - what Voice-Follow would have shown (shadow mode)
//   events.jsonl       - matches, pauses, audio segment boundaries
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
const labelOf = (nav) => ({
  shabadId: nav.activeShabadId ?? null,
  verseId: nav.activeVerseId ?? null,
  bani: nav.isSundarGutkaBani ? (nav.sundarGutkaBaniId ?? null) : null,
  ceremony: nav.isCeremonyBani ? (nav.ceremonyId ?? null) : null,
  slide: nav.isMiscSlide ? nav.miscSlideText || true : null,
});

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
const NOTICE_VERSION = 1;

const ShadowCollector = () => {
  const nav = useStoreState((state) => state.navigator);
  const {
    shadowRecording,
    shadowTester,
    shadowNotice,
    hfToken,
    voiceFollowEnabled,
    statistics,
    dataRecording,
  } = useStoreState((state) => state.userSettings);
  // Anonymous usage events (vfAnalytics.js) honour STTM's "Collect statistics" setting.
  vfAnalytics.setAllowed(statistics);
  const { setShadowRecording, setShadowTester, setShadowNotice } = useStoreActions(
    (actions) => actions.userSettings,
  );
  // For the "Recording audio" chip in the workspace bar (RecordingNotice.jsx).
  const { setShadowMicState } = useStoreActions((actions) => actions.app);
  // The Hugging Face write token: baked in at build (VF_HF_TOKEN), or a saved setting.
  const hfTokenRef = useRef('');
  hfTokenRef.current = (hfToken || '').trim() || (HF_TOKEN.startsWith('__') ? '' : HF_TOKEN);
  const tester = readTester(shadowTester);
  const [name, setName] = useState(tester.name || '');
  const [gurdwara, setGurdwara] = useState(tester.gurdwara || '');
  const sessionRef = useRef(null);
  // A session runs only while the sevadaar is working (see service.js).
  const [active, setActive] = useState(false);
  const startReasonRef = useRef('');
  const lastChangeRef = useRef(Date.now());
  const [restarts, setRestarts] = useState(0);
  const [earRestarts, setEarRestarts] = useState(0); // the listener moved to another microphone
  const startingRef = useRef(false); // waiting for the microphone (e.g. the permission prompt)
  const preRollRef = useRef(null); // audio from before the session, handed over by the listener
  const discardRef = useRef(false); // the session turned out to be noise: delete, do not upload
  const lastDiscardRef = useRef(0); // when the last noise session was thrown away

  // audio: a registered tester with recording on (audio, words heard, everything below).
  // Otherwise (recording turned off, or no name given yet) a usage log only: what was on screen,
  // what Voice Autopilot did, loudness numbers and the computer's name, never audio or heard
  // words, so the team can see how Autopilot is used. "Collect statistics" off, or STTM Data
  // recording on, turns the usage log off too.
  const registered = !!tester.name;
  const audio = SHADOW_BUILD && registered && shadowRecording !== false;
  const usageLog = SHADOW_BUILD && !audio && statistics !== false && dataRecording !== true;
  const enabled = audio || usageLog;
  // Without a registration the sessions group under the computer's name.
  const logTester = registered
    ? tester
    : { name: '', gurdwara: tester.gurdwara || machineName(), id: `pc-${machineName()}` };
  useEffect(() => {
    if (audio) lookupPublicIp();
  }, [audio]);

  // The uploader runs from the moment a registered tester opens the app, so a session left
  // on disk by a crash or a killed app reaches S3 even if the sevadaar never records again.
  useEffect(() => {
    if (enabled) {
      uploader.start(shadowRoot(), logTester, {
        audio,
        hfOn: () => audio && !!hfTokenRef.current,
        log: diag,
      });
      if (audio) hf.start(shadowRoot(), () => hfTokenRef.current, diag);
    }
    // Recording turned off (Settings, the chip or the first-launch card): stop sending now.
    // This cleanup runs before the session's below, so the session that just ended is not
    // queued either; it stays on disk and goes once recording is turned back on.
    return () => {
      uploader.stop();
      hf.stop();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [enabled, audio]);

  // An older install stored the registration as plain JSON (with spaces): re-save it packed.
  useEffect(() => {
    if (tester.name && shadowTester && /\s/.test(shadowTester)) setShadowTester(packTester(tester));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [shadowTester]);
  const recording = enabled && active;

  // Begin a session now (not from a screen change): the room started sounding, or the
  // sevadaar pressed Start in Voice-Follow. Whatever the listener heard just before comes
  // along as the session's opening audio.
  const beginNow = (reason) => {
    if (!enabled || active) return;
    if (!storage.canStart(shadowRoot())) {
      diag('storage: disk nearly full, not starting a recording');
      return;
    }
    // Right after a noise session was thrown away, sound alone waits a while.
    if (reason === 'sound' && Date.now() - lastDiscardRef.current < SHADOW_DISCARD_COOLDOWN_MS) {
      return;
    }
    // Audio from before the start is dropped if another microphone has been picked since.
    const oldMic = listener.micChanged();
    const heard = audio ? listener.takePreRoll() : null;
    preRollRef.current = oldMic ? null : heard;
    startReasonRef.current = reason;
    lastChangeRef.current = Date.now();
    setActive(true);
  };
  const beginNowRef = useRef(beginNow);
  beginNowRef.current = beginNow;

  // With no session running, the listener watches the room so unattended kirtan is collected.
  // Only while recording is on: a usage log never opens the microphone itself.
  useEffect(() => {
    if (!audio || active) {
      listener.stop();
      if (!audio) setShadowMicState('off');
      return undefined;
    }
    let live = true;
    listener
      .start(() => beginNowRef.current('sound'))
      .then(() => {
        if (live && listener.running()) setShadowMicState('listening');
        // Picked while the listener was still opening.
        if (live && listener.micChanged()) setEarRestarts((n) => n + 1);
      })
      .catch((e) => {
        diag(`listener: ${e.message}`);
        if (live) setShadowMicState('off');
      });
    return () => {
      live = false;
      listener.stop();
    };
  }, [audio, active, earRestarts, setShadowMicState]);

  // Pressing Start in Voice-Follow begins a session at once, so its search is recorded too.
  useEffect(() => {
    // Whatever is open (a running session, or the listener) moves to the microphone chosen for
    // Voice Autopilot: when the choice changes, and at Start (a phone may have connected since).
    const followMic = () => {
      if (sessionRef.current?.followMic) sessionRef.current.followMic();
      else if (listener.onOldMic()) setEarRestarts((n) => n + 1);
    };
    const onStart = () => {
      beginNowRef.current('voice-follow start');
      followMic();
    };
    window.addEventListener('vf-shadow-start', onStart);
    window.addEventListener('vf-mic-chosen', followMic);
    return () => {
      window.removeEventListener('vf-shadow-start', onStart);
      window.removeEventListener('vf-mic-chosen', followMic);
    };
  }, []);

  useEffect(() => {
    if (!recording) return undefined;
    let stopped = false;
    let segTimer = null;
    let meterTimer = null;
    const withAudio = audio;
    const start = async () => {
      startingRef.current = true;
      try {
        // A usage log opens no microphone: its loudness comes from Voice Autopilot (if running).
        const stream = withAudio ? await openMic() : null;
        const micName = stream ? stream.getAudioTracks()[0]?.label || '' : await micLabel();
        if (stopped) {
          if (stream) stream.getTracks().forEach((t) => t.stop());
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
        if (stream) {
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
        }
        // The audio from just before (the listener's pre-roll) opens the session, so the
        // session clock starts that much earlier and every timeline lines up with it.
        // A usage log never takes it: a pre-roll left over from a recording that did not start
        // (recording was switched off, or the microphone failed) is dropped, not written.
        const pre = withAudio ? preRollRef.current : null;
        preRollRef.current = null;
        const startedAt = Date.now();
        const t0 = startedAt - (pre ? Math.round(pre.seconds * 1000) : 0);
        const id = new Date(t0).toISOString().replace(/[:.]/g, '-');
        const dir = path.join(shadowRoot(), id);
        fs.mkdirSync(dir, { recursive: true });
        if (pre) {
          try {
            fs.writeFileSync(path.join(dir, 'audio-pre.wav'), listener.wavBytes(pre));
          } catch (_) {
            /* never disturb the sevadaar */
          }
        }
        discardRef.current = false;
        const s = { dir, t0, startedAt, stream, rec, recording: false, reopened: 0, seg: 0 };
        sessionRef.current = s;
        startingRef.current = false;
        if (withAudio) setShadowMicState('recording');
        const machine = machineFacts();
        if (!withAudio) {
          // A usage log keeps the computer's name and specs, not the login name or location.
          delete machine.user;
          delete machine.publicIp;
        }
        fs.writeFileSync(
          path.join(dir, 'session.json'),
          JSON.stringify(
            {
              id,
              tester: logTester,
              machine,
              audio: withAudio,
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
              startedBy: startReasonRef.current,
              preRollSeconds: pre ? Math.round(pre.seconds * 10) / 10 : 0,
            },
            null,
            1,
          ),
        );
        bus.begin(dir, t0, { audio: withAudio });
        bus.note({ type: 'session_start', reason: startReasonRef.current });
        if (pre) bus.note({ type: 'pre_roll', file: 'audio-pre.wav', seconds: pre.seconds });
        bus.human(labelOf(nav));
        if (!withAudio) return;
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
        };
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
        setShadowMicState('off');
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
      setShadowMicState('off');
      let written = Promise.resolve();
      try {
        if (s.rec) {
          writeRecorderHealth(s);
          s.recording = false;
          written = s.rec.close();
        }
      } catch (_) {
        /* already stopped */
      }
      try {
        if (s.stream) s.stream.getTracks().forEach((t) => t.stop());
      } catch (_) {
        /* already gone */
      }
      bus.end();
      if (discardRef.current) {
        discardRef.current = false;
        try {
          fs.rmSync(s.dir, { recursive: true, force: true });
          diag(`discarded ${path.basename(s.dir)}: the room started it and no words were heard`);
        } catch (_) {
          /* ignore */
        }
        return;
      }
      // Upload once the last audio file is fully on disk.
      if (quitting !== true) written.then(() => uploader.enqueueSession(s.dir));
    };
    const onUnload = () => stop(true);
    window.addEventListener('beforeunload', onUnload);
    uploader.start(shadowRoot(), logTester, { audio: withAudio });
    return () => {
      window.removeEventListener('beforeunload', onUnload);
      stop(false);
    };
    // Once per active service (or watchdog restart); the label effect records every change.
    // Recording turned on or off mid-service ends this session and starts the other kind.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [recording, restarts, audio]);

  // Stop when the sevadaar has been idle long enough (service.js decides).
  useEffect(() => {
    if (!recording) return undefined;
    const timer = setInterval(() => {
      const s = sessionRef.current;
      if (storage.mustStop(shadowRoot())) {
        bus.note({ type: 'session_stop', reason: 'disk_low' });
        setActive(false);
        return;
      }
      const reason = service.stopReason({
        now: Date.now(),
        startedAt: s ? s.startedAt : Date.now(),
        startedBy: startReasonRef.current,
        lastChangeAt: lastChangeRef.current,
        lastHeardAt: bus.lastHeardAt(),
        lastSoundAt: bus.lastSoundAt(),
        vfUpAt: bus.vfUpAt(),
      });
      if (!reason) return;
      bus.note({ type: 'session_stop', reason });
      if (
        reason === 'no_words' ||
        service.discardOnStop({
          now: Date.now(),
          startedAt: s ? s.startedAt : Date.now(),
          startedBy: startReasonRef.current,
          lastHeardAt: bus.lastHeardAt(),
          vfUpAt: bus.vfUpAt(),
        })
      ) {
        discardRef.current = true;
        lastDiscardRef.current = Date.now();
      }
      setActive(false);
    }, 20000);
    return () => clearInterval(timer);
  }, [recording]);

  // Watchdog: while a service is active, recording must be on. If it ever stopped, note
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

  // Every change of what is on screen, timestamped against the audio; the first change
  // after the app opens starts a session.
  const label = labelOf(nav);
  const key = JSON.stringify(label);
  const prevKeyRef = useRef(null);
  useEffect(() => {
    const prev = prevKeyRef.current;
    prevKeyRef.current = key;
    if (sessionRef.current) bus.human(label);
    if (enabled && !active && service.shouldStart(prev, key) && storage.canStart(shadowRoot())) {
      let what = 'cleared';
      if (bus.contentKey(label)) what = bus.contentKey(label);
      else if (label.slide) what = 'slide';
      startReasonRef.current = `screen: ${what}`;
      lastChangeRef.current = Date.now();
      setActive(true);
    } else if (prev != null && key !== prev) {
      lastChangeRef.current = Date.now();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);

  // First launch (and once more whenever NOTICE_VERSION is bumped): what is recorded, and
  // a real choice. Registering (name, Gurdwara) is how sessions are grouped, so OK needs a
  // name; "Turn off recording" needs nothing. If recording is later turned back on without
  // a registration, the card comes back to ask for the name.
  const noticeSeen = Number(shadowNotice) >= NOTICE_VERSION;
  const cardShown = SHADOW_BUILD && shadowRecording !== false && !(registered && noticeSeen);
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
  if (!SHADOW_BUILD || shadowRecording === false || (registered && noticeSeen)) return null;

  return (
    <div className="shadow-consent">
      <div className="shadow-consent-card" role="dialog" aria-labelledby="shadow-consent-title">
        <div className="shadow-consent-icon" aria-hidden="true">
          <i className="fa fa-microphone" />
        </div>
        <h2 id="shadow-consent-title">Voice Autopilot records audio</h2>
        <ShortNotice />
        <p className="shadow-consent-more">
          Click the &quot;Recording audio&quot; label at the top of STTM any time for the full
          details.
        </p>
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
            className="shadow-consent-off"
            onClick={() => {
              vfAnalytics.once('recording_choice', 'vf_recording_choice', { label: 'declined' });
              setShadowNotice(NOTICE_VERSION);
              setShadowRecording(false);
            }}
          >
            Turn off recording
          </button>
          <button
            type="button"
            className="shadow-consent-yes"
            disabled={!registered && !name.trim()}
            onClick={() => {
              if (!registered) {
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
              setShadowRecording(true);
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
