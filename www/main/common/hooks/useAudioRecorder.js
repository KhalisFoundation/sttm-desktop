import { useEffect, useRef } from 'react';
import { ipcRenderer } from 'electron';
import { inputConstraints } from '../mic-check';

const fs = require('fs');
const path = require('path');
const { queue, getActive, setActive, hold, release } = require('../../data-recording/uploads');
const pcm = require('../../data-recording/pcm');

// Auto-record keeps this much audio from just before the first pangti goes up (the line is usually
// being sung while the sevadaar is still finding it).
const PRE_ROLL_S = 20;

// How much of a recording had sound, kept with it (soundShare). A block (128 ms) counts as sound
// when its loudness (RMS, 0..1) reaches SOUND_LEVEL: a fan or an empty hall is about 0.001 to
// 0.003, a diwan through a mixer or laptop mic is far above.
const SOUND_LEVEL = 0.006;

const RETRY_MS = 5 * 60 * 1000;

// Recordings not uploaded yet (offline at the time, or the app was closed first). Tried at
// launch, whenever the internet comes back, and every few minutes while the app is open.
const pushPending = async () => {
  const prefs = await ipcRenderer.invoke('get-recording-settings');
  const root = prefs && prefs.recordingsDir;
  if (!root) return;
  queue.setRoot(root);
  await queue.pushPending();
};

// Records straight to disk: 16 kHz mono 16-bit WAV written as it goes, samples taken on the audio
// thread (no dropouts when the page is busy), the browser's own resampler (no aliasing), raw
// microphone (no echo cancellation, noise suppression or auto gain). Memory stays flat for long
// recordings, and a crash leaves a valid file missing only the last few seconds.
export const useAudioRecorder = () => {
  const recRef = useRef(null);
  const streamRef = useRef(null);
  const openDeviceRef = useRef(null); // the input the open microphone was opened on
  const pendingRef = useRef(null); // a start that is still opening the microphone
  const soundRef = useRef({ blocks: 0, loud: 0 }); // of the part being recorded
  const agcRef = useRef(false); // the open microphone has automatic gain on
  const armedRef = useRef(false); // Auto-record is on: the microphone stays open between diwans
  const partStartRef = useRef(null); // the recorder's totals when the part being recorded began

  useEffect(() => {
    const retry = () => pushPending().catch(() => {});
    retry();
    window.addEventListener('online', retry);
    const retryTimer = setInterval(retry, RETRY_MS);

    const chosenDevice = () => {
      try {
        return window.localStorage.getItem('sttm-data-mic-device') || 'default';
      } catch (_) {
        return 'default'; // the system default
      }
    };

    // Opens the chosen microphone. holdSeconds > 0: audio from before a file is begun is kept
    // (Auto-record waiting for the first pangti).
    const openMic = async (holdSeconds) => {
      const deviceId = chosenDevice();
      openDeviceRef.current = deviceId;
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
      setActive(folderPath);
      partStartRef.current = null;
      // Auto-record's open microphone is not the input chosen since: change to that one.
      if (recRef.current && openDeviceRef.current !== chosenDevice()) await closeMic();
      if (!recRef.current) await openMic(armedRef.current ? PRE_ROLL_S : 0);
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
    // Chained on pendingRef straight away, so a Record that comes meanwhile waits for it: never two
    // microphones open at once.
    const handleArm = (_event, { armed }) => {
      const before = pendingRef.current;
      pendingRef.current = (async () => {
        if (before) await before.catch(() => {});
        armedRef.current = armed;
        // Set up again with another input while waiting: move the open microphone to it now.
        if (armed && recRef.current && !getActive() && openDeviceRef.current !== chosenDevice()) {
          await closeMic();
        }
        if (armed && !recRef.current) await openMic(PRE_ROLL_S);
        else if (!armed && recRef.current && !getActive()) await closeMic();
      })().catch((e) => {
        // eslint-disable-next-line no-console
        console.warn(`recording: microphone did not start: ${e.message}`);
      });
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
      release(folderPath);
      queue.push(folderPath);
    };

    const stopCapture = async (folderPath) => {
      const rec = recRef.current;
      const health = rec ? rec.health() : null;
      const sound = soundRef.current;
      soundRef.current = { blocks: 0, loud: 0 };
      hold(folderPath); // not uploaded until its files are finished (finishPart)
      if (armedRef.current && rec) {
        await rec.end(); // Auto-record keeps waiting for the next diwan
      } else {
        await closeMic();
      }
      setActive(null);
      if (!rec) {
        release(folderPath);
        fs.rmSync(folderPath, { recursive: true, force: true }); // the microphone never opened
        return;
      }
      finishPart(folderPath, pcm.partHealth(health, partStartRef.current), sound);
    };

    // The main process closed one part and opened the next (every 10 minutes, in Record and in
    // Auto-record). The WAV switches between two samples, so nothing is lost; the finished part
    // then uploads while the recording goes on.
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
      hold(prev.folderPath); // not uploaded until its files are finished (finishPart)
      setActive(next.folderPath);
      ipcRenderer.send('recording-audio-started', { at: Date.now() });
      const part = pcm.partHealth(health, partStartRef.current);
      partStartRef.current = health;
      await done;
      finishPart(prev.folderPath, part, sound);
    };

    const handleToggle = async (_event, { isRecording, sessionId, folderPath }) => {
      if (isRecording) {
        // Chained straight away (not after an await), so an Auto-record change that comes next
        // waits for this start, and this start waits for one under way.
        const before = pendingRef.current;
        pendingRef.current = (async () => {
          if (before) await before.catch(() => {}); // still opening
          await startCapture(sessionId, folderPath);
        })().catch((e) => {
          // eslint-disable-next-line no-console
          console.warn(`recording: microphone did not start: ${e.message}`);
        });
      } else {
        // The stop is finished before anything after it starts: a Record pressed right after a
        // Stop would otherwise have its microphone closed by the stop still under way.
        const before = pendingRef.current;
        pendingRef.current = (async () => {
          if (before) await before.catch(() => {});
          await stopCapture(folderPath);
        })().catch((e) => {
          // eslint-disable-next-line no-console
          console.warn(`recording: stop did not finish cleanly: ${e.message}`);
        });
      }
    };

    // The input was changed in the Record card while Auto-record waits with its microphone open:
    // reopen it on the new input now, so the audio from before the first pangti is still there.
    // Chained on pendingRef straight away, so a Record or Stop that comes next waits for it: never
    // two microphones open at once.
    const handleInput = () => {
      const before = pendingRef.current;
      pendingRef.current = (async () => {
        if (before) await before.catch(() => {});
        if (!armedRef.current || getActive()) return;
        if (recRef.current) {
          if (openDeviceRef.current === chosenDevice()) return;
          await closeMic();
        }
        // Also when the microphone did not open on the old input (missing at launch).
        await openMic(PRE_ROLL_S);
      })().catch((e) => {
        // eslint-disable-next-line no-console
        console.warn(`recording: microphone did not start: ${e.message}`);
      });
    };
    window.addEventListener('sttm-data-input-changed', handleInput);

    ipcRenderer.on('recording-toggle', handleToggle);
    ipcRenderer.on('recording-roll', handleRoll);
    ipcRenderer.on('recording-arm', handleArm);
    return () => {
      window.removeEventListener('sttm-data-input-changed', handleInput);
      ipcRenderer.removeListener('recording-toggle', handleToggle);
      ipcRenderer.removeListener('recording-roll', handleRoll);
      ipcRenderer.removeListener('recording-arm', handleArm);
      window.removeEventListener('online', retry);
      clearInterval(retryTimer);
    };
  }, []);
};
