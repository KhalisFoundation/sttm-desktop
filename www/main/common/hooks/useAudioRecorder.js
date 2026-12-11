import { useEffect, useRef } from 'react';
import { ipcRenderer } from 'electron';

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

// Upload one finished recording to Azure, then add it to the Hugging Face dataset. The local copy
// is removed once both have it. If Azure fails (offline) it stays and is retried at the next
// launch; so does a recording whose Hugging Face copy did not go through yet.
const sending = new Set(); // recordings being uploaded right now
let activeDir = null; // the recording being made: never touched until it has stopped
const RETRY_MS = 5 * 60 * 1000;

const pushRecordingOnce = async (dir) => {
  const session = readSession(dir);
  if (!session || !uploadsOn()) return false;
  const started = Date.now();
  const azureDone = path.join(dir, 'azure-pushed.json');
  try {
    if (!fs.existsSync(azureDone)) {
      const repo = await azure.pushRecording(dir, { url: UPLOAD_URL, sas: UPLOAD_SAS });
      fs.writeFileSync(azureDone, JSON.stringify({ at: new Date().toISOString() }));
      // eslint-disable-next-line no-console
      console.log(`recording: pushed ${path.basename(dir)} -> ${repo}`);
      ipcRenderer.send('recording-upload-result', {
        ok: true,
        seconds: (Date.now() - started) / 1000,
      });
    }
  } catch (e) {
    // eslint-disable-next-line no-console
    console.warn(`recording: upload of ${path.basename(dir)} failed: ${e.message}`);
    ipcRenderer.send('recording-upload-result', {
      ok: false,
      seconds: (Date.now() - started) / 1000,
    });
    return false;
  }
  if (await pushToHuggingFace(dir)) fs.rmSync(dir, { recursive: true, force: true });
  return true;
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
  if (!root || !uploadsOn() || !fs.existsSync(root)) return;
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

  useEffect(() => {
    pushPending();
    const retry = () => pushPending().catch(() => {});
    window.addEventListener('online', retry);
    const retryTimer = setInterval(retry, RETRY_MS);

    const startCapture = async (sessionId, folderPath) => {
      activeDir = folderPath;
      let deviceId = 'default';
      try {
        deviceId = window.localStorage.getItem('sttm-data-mic-device') || 'default';
      } catch (_) {
        /* the system default */
      }
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          deviceId: deviceId === 'default' ? undefined : { exact: deviceId },
          channelCount: 1,
          echoCancellation: false,
          noiseSuppression: false,
          autoGainControl: false,
        },
      });
      streamRef.current = stream;
      const rec = await pcm.open(stream, { holdSeconds: 0 });
      recRef.current = rec;
      const audioDir = path.join(folderPath, 'audio');
      fs.mkdirSync(audioDir, { recursive: true });
      rec.begin(path.join(audioDir, `${sessionId}.wav`));
      ipcRenderer.send('recording-audio-started', { at: Date.now() });
    };

    const stopCapture = async (folderPath) => {
      if (pendingRef.current) await pendingRef.current.catch(() => {});
      const rec = recRef.current;
      recRef.current = null;
      let health = null;
      if (rec) {
        health = rec.health();
        await rec.close();
      }
      if (streamRef.current) {
        streamRef.current.getTracks().forEach((track) => track.stop());
        streamRef.current = null;
      }
      // How complete the audio is (1.0 = nothing missing), kept with the recording.
      try {
        const f = path.join(folderPath, 'session.json');
        const session = JSON.parse(fs.readFileSync(f, 'utf8'));
        fs.writeFileSync(f, JSON.stringify({ ...session, audio: health }, null, 1));
      } catch (_) {
        /* session.json missing: upload still works from the WAV */
      }
      activeDir = null;
      pushRecording(folderPath);
    };

    const handleToggle = (_event, { isRecording, sessionId, folderPath }) => {
      if (isRecording) {
        pendingRef.current = startCapture(sessionId, folderPath).catch((e) => {
          // eslint-disable-next-line no-console
          console.warn(`recording: microphone did not start: ${e.message}`);
        });
      } else {
        stopCapture(folderPath);
      }
    };

    ipcRenderer.on('recording-toggle', handleToggle);
    return () => {
      ipcRenderer.removeListener('recording-toggle', handleToggle);
      window.removeEventListener('online', retry);
      clearInterval(retryTimer);
    };
  }, []);
};
