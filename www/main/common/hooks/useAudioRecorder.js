import { useEffect, useRef } from 'react';
import { ipcRenderer } from 'electron';
import { inputConstraints } from '../mic-check';

const fs = require('fs');
const path = require('path');
const azure = require('../../data-recording/azure-upload');
const hf = require('../../data-recording/hf-upload');
// The Shadower's Azure container and its append-only key, injected at build (VF_UPLOAD_SAS),
// and the Hugging Face write token for the second copy (VF_HF_TOKEN).
const {
  UPLOAD_URL,
  UPLOAD_SAS,
  HF_TOKEN,
  HF_NAMESPACE,
} = require('../../addons/voice-follow/shadow/config');
const pcm = require('../../data-recording/pcm');

const uploadsOn = () => azure.configured(UPLOAD_URL, UPLOAD_SAS);
// The Hugging Face copy is tried this many times (one per launch) before the local copy is let go.
const HF_MAX_TRIES = 5;

const readJson = (f, d) => {
  try {
    return JSON.parse(fs.readFileSync(f, 'utf8'));
  } catch (_) {
    return d;
  }
};

const readSession = (dir) => readJson(path.join(dir, 'session.json'), null);

// Second copy, in the one Hugging Face dataset. True when the local copy is no longer needed for
// it: pushed, not set up in this build, the key was rejected, or it has failed too many times
// (the recording is safe in Azure either way).
const pushToHuggingFace = async (dir) => {
  if (!hf.configured(HF_TOKEN) || fs.existsSync(path.join(dir, 'hf-pushed.json'))) return true;
  const id = path.basename(dir);
  try {
    const where = await hf.pushRecording(dir, { token: HF_TOKEN, namespace: HF_NAMESPACE });
    // eslint-disable-next-line no-console
    console.log(`recording: pushed ${id} -> ${where}`);
    return true;
  } catch (e) {
    const triesFile = path.join(dir, 'hf-tries.json');
    const tries = (readJson(triesFile, {}).tries || 0) + 1;
    fs.writeFileSync(triesFile, JSON.stringify({ tries, last: e.message.slice(0, 200) }));
    // eslint-disable-next-line no-console
    console.warn(`recording: Hugging Face copy of ${id} failed (${tries}): ${e.message}`);
    return e.status === 401 || e.status === 403 || tries >= HF_MAX_TRIES;
  }
};

// Auto-record keeps this much audio from just before the first pangti goes up (the line is usually
// being sung while the sevadaar is still finding it).
const PRE_ROLL_S = 20;

// How much of a recording had sound, kept with it (soundShare). A block (128 ms) counts as sound
// when its loudness (RMS, 0..1) reaches SOUND_LEVEL: a fan or an empty hall is about 0.001 to
// 0.003, a diwan through a mixer or laptop mic is far above.
const SOUND_LEVEL = 0.006;

const sending = new Set(); // recordings being uploaded right now
let activeDir = null; // the recording being made: never touched until it has stopped
const RETRY_MS = 5 * 60 * 1000;

// Each copy is sent on its own: a build without the Azure key still sends the Hugging Face copy,
// and the other way round.
const anyUpload = () => uploadsOn() || hf.configured(HF_TOKEN);

const pushRecordingOnce = async (dir) => {
  const session = readSession(dir);
  if (!session || !anyUpload()) return false;
  const started = Date.now();
  const azureDone = path.join(dir, 'azure-pushed.json');
  let azureOk = !uploadsOn() || fs.existsSync(azureDone);
  if (!azureOk) {
    try {
      const repo = await azure.pushRecording(dir, { url: UPLOAD_URL, sas: UPLOAD_SAS });
      fs.writeFileSync(azureDone, JSON.stringify({ at: new Date().toISOString() }));
      azureOk = true;
      // eslint-disable-next-line no-console
      console.log(`recording: pushed ${path.basename(dir)} -> ${repo}`);
    } catch (e) {
      // eslint-disable-next-line no-console
      console.warn(`recording: upload of ${path.basename(dir)} failed: ${e.message}`);
    }
    ipcRenderer.send('recording-upload-result', {
      ok: azureOk,
      seconds: (Date.now() - started) / 1000,
    });
  }
  const hfOk = await pushToHuggingFace(dir);
  // The local copy goes once every copy this build makes has it. Otherwise it stays and is
  // tried again (when the internet is back, every few minutes, and at the next launch).
  if (azureOk && hfOk) fs.rmSync(dir, { recursive: true, force: true });
  return azureOk && hfOk;
};

const pushRecording = async (dir) => {
  if (sending.has(dir)) return true; // already on its way
  sending.add(dir);
  try {
    return await pushRecordingOnce(dir);
  } finally {
    sending.delete(dir);
  }
};

// Recordings not uploaded yet (offline at the time, or the app was closed first). Tried at
// launch, whenever the internet comes back, and every few minutes while the app is open.
const pushPending = async () => {
  const prefs = await ipcRenderer.invoke('get-recording-settings');
  const root = prefs && prefs.recordingsDir;
  if (!root || !anyUpload() || !fs.existsSync(root)) return;
  const dirs = fs
    .readdirSync(root)
    .map((id) => path.join(root, id))
    .filter((d) => {
      const id = path.basename(d);
      return (
        d !== activeDir &&
        fs.existsSync(path.join(d, 'session.json')) &&
        fs.existsSync(path.join(d, 'audio', `${id}.wav`))
      );
    })
    .sort();
  // eslint-disable-next-line no-restricted-syntax
  for (const dir of dirs) {
    // eslint-disable-next-line no-await-in-loop
    if (!(await pushRecording(dir))) break; // offline: try again next launch
  }
};

// Records straight to disk: 16 kHz mono 16-bit WAV written as it goes, samples taken on the audio
// thread (no dropouts when the page is busy), the browser's own resampler (no aliasing), raw
// microphone (no echo cancellation, noise suppression or auto gain). Memory stays flat for long
// recordings, and a crash leaves a valid file missing only the last few seconds.
export const useAudioRecorder = () => {
  const recRef = useRef(null);
  const streamRef = useRef(null);
  const pendingRef = useRef(null); // a start that is still opening the microphone
  const soundRef = useRef({ blocks: 0, loud: 0 }); // of the part being recorded
  const agcRef = useRef(false); // the open microphone has automatic gain on
  const armedRef = useRef(false); // Auto-record is on: the microphone stays open between diwans

  useEffect(() => {
    pushPending();
    const retry = () => pushPending().catch(() => {});
    window.addEventListener('online', retry);
    const retryTimer = setInterval(retry, RETRY_MS);

    // Opens the chosen microphone. holdSeconds > 0: audio from before a file is begun is kept
    // (Auto-record waiting for the first pangti).
    const openMic = async (holdSeconds) => {
      let deviceId = 'default';
      try {
        deviceId = window.localStorage.getItem('sttm-data-mic-device') || 'default';
      } catch (_) {
        /* the system default */
      }
      const { audio, agc } = await inputConstraints(deviceId);
      agcRef.current = agc;
      const stream = await navigator.mediaDevices.getUserMedia({ audio });
      streamRef.current = stream;
      soundRef.current = { blocks: 0, loud: 0 };
      recRef.current = await pcm.open(stream, {
        holdSeconds,
        onChunk: (block) => {
          let sum = 0;
          for (let i = 0; i < block.length; i += 1) sum += block[i] * block[i];
          soundRef.current.blocks += 1;
          if (Math.sqrt(sum / block.length) / 32768 >= SOUND_LEVEL) soundRef.current.loud += 1;
        },
      });
    };

    const closeMic = async () => {
      const rec = recRef.current;
      recRef.current = null;
      if (rec) await rec.close();
      if (streamRef.current) {
        streamRef.current.getTracks().forEach((track) => track.stop());
        streamRef.current = null;
      }
    };

    const startCapture = async (sessionId, folderPath) => {
      activeDir = folderPath;
      if (!recRef.current) await openMic(0);
      const rec = recRef.current;
      // Audio kept from before this moment is written first, so the file starts that much earlier.
      const held = rec.heldSeconds();
      soundRef.current = { blocks: 0, loud: 0 };
      const audioDir = path.join(folderPath, 'audio');
      fs.mkdirSync(audioDir, { recursive: true });
      rec.begin(path.join(audioDir, `${sessionId}.wav`));
      ipcRenderer.send('recording-audio-started', { at: Date.now() - held * 1000 });
    };

    // Auto-record on: wait with the microphone open (nothing is saved until the first pangti).
    // Off: close the microphone unless a recording is being made.
    const handleArm = async (_event, { armed }) => {
      if (pendingRef.current) await pendingRef.current.catch(() => {});
      armedRef.current = armed;
      if (armed && !recRef.current) {
        pendingRef.current = openMic(PRE_ROLL_S).catch((e) => {
          // eslint-disable-next-line no-console
          console.warn(`recording: microphone did not start: ${e.message}`);
        });
      } else if (!armed && recRef.current && !activeDir) {
        closeMic();
      }
    };

    // A part (or a whole recording) is finished: note how complete its audio is, then upload it.
    const finishPart = (folderPath, health, sound) => {
      const soundShare = sound.blocks ? Math.round((sound.loud / sound.blocks) * 1000) / 1000 : 0;
      let session = null;
      try {
        const f = path.join(folderPath, 'session.json');
        session = JSON.parse(fs.readFileSync(f, 'utf8'));
        // partSeconds: the length of this file's audio, from the file itself.
        const id = path.basename(folderPath);
        const bytes = fs.statSync(path.join(folderPath, 'audio', `${id}.wav`)).size;
        const partSeconds = Math.round(((bytes - 44) / 2 / health.rate) * 10) / 10;
        // An Auto-record microphone is open long before and between recordings, so the whole-run
        // numbers say nothing about this file.
        const whole = session.always
          ? { rate: health.rate, writeErrors: health.writeErrors }
          : health;
        // agc: recorded with the system's automatic gain (every input except a mixer).
        session = {
          ...session,
          audio: { ...whole, partSeconds, soundShare, agc: agcRef.current },
        };
        fs.writeFileSync(f, JSON.stringify(session, null, 1));
      } catch (_) {
        /* session.json missing: upload still works from the WAV */
      }
      pushRecording(folderPath);
    };

    const stopCapture = async (folderPath) => {
      if (pendingRef.current) await pendingRef.current.catch(() => {});
      const rec = recRef.current;
      const health = rec ? rec.health() : null;
      const sound = soundRef.current;
      soundRef.current = { blocks: 0, loud: 0 };
      if (armedRef.current && rec) {
        await rec.end(); // Auto-record keeps waiting for the next diwan
      } else {
        await closeMic();
      }
      activeDir = null;
      if (!rec) {
        fs.rmSync(folderPath, { recursive: true, force: true }); // the microphone never opened
        return;
      }
      finishPart(folderPath, health, sound);
    };

    // Auto-record: the main process closed one part and opened the next. The WAV switches
    // between two samples, so nothing is lost; the finished part then uploads.
    const handleRoll = async (_event, { prev, next }) => {
      if (pendingRef.current) await pendingRef.current.catch(() => {});
      const rec = recRef.current;
      if (!rec) {
        // The microphone never opened: there is no audio for that part.
        fs.rmSync(prev.folderPath, { recursive: true, force: true });
        return;
      }
      const sound = soundRef.current;
      soundRef.current = { blocks: 0, loud: 0 };
      const health = rec.health();
      const done = rec.end();
      const audioDir = path.join(next.folderPath, 'audio');
      fs.mkdirSync(audioDir, { recursive: true });
      rec.begin(path.join(audioDir, `${next.sessionId}.wav`));
      activeDir = next.folderPath;
      ipcRenderer.send('recording-audio-started', { at: Date.now() });
      await done;
      finishPart(prev.folderPath, health, sound);
    };

    const handleToggle = async (_event, { isRecording, sessionId, folderPath }) => {
      if (isRecording) {
        if (pendingRef.current) await pendingRef.current.catch(() => {}); // still opening
        pendingRef.current = startCapture(sessionId, folderPath).catch((e) => {
          // eslint-disable-next-line no-console
          console.warn(`recording: microphone did not start: ${e.message}`);
        });
      } else {
        stopCapture(folderPath);
      }
    };

    ipcRenderer.on('recording-toggle', handleToggle);
    ipcRenderer.on('recording-roll', handleRoll);
    ipcRenderer.on('recording-arm', handleArm);
    return () => {
      ipcRenderer.removeListener('recording-toggle', handleToggle);
      ipcRenderer.removeListener('recording-roll', handleRoll);
      ipcRenderer.removeListener('recording-arm', handleArm);
      window.removeEventListener('online', retry);
      clearInterval(retryTimer);
    };
  }, []);
};
