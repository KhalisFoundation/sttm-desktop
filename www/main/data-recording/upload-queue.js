// The upload queue for STTM Data recordings, and what the app can say about it.
//
// Every finished recording (or 10-minute part of one) is a folder on this computer. The queue
// sends its main copy to Azure and its second copy to Hugging Face, lets the folder go once both
// are done, and keeps trying whatever is left. Main copies always go first: no second copy is
// sent while a recording is still waiting for its main one. It also keeps a small status (how many are still
// waiting, when the last one went up, whether the second copy is failing) so the Record bar and
// Settings can show it and nothing fails silently.
const fs = require('fs');
const path = require('path');

const RATE = 16000;
// The Hugging Face copy is tried this many times before the local copy is let go.
const HF_MAX_TRIES = 5;
// An upload that has not finished in this long is given up for now and tried again later, so one
// stuck connection cannot hold every recording behind it: 10 minutes, plus a minute for every
// megabyte (a 10-minute part is about 19 MB).
const pushTimeoutMs = (bytes) => (10 + bytes / 1e6) * 60 * 1000;

const readJson = (f, d) => {
  try {
    return JSON.parse(fs.readFileSync(f, 'utf8'));
  } catch (_) {
    return d;
  }
};

const wavOf = (dir) => path.join(dir, 'audio', `${path.basename(dir)}.wav`);

// Seconds of audio in a recording folder (0 when there is no audio file).
const audioSeconds = (dir) => {
  try {
    return Math.max(0, (fs.statSync(wavOf(dir)).size - 44) / 2 / RATE);
  } catch (_) {
    return 0;
  }
};

// A finished recording: its files were written at Stop (or when a part closed).
const finished = (dir) =>
  fs.existsSync(path.join(dir, 'session.json')) && fs.existsSync(wavOf(dir));

// When the recording (or part) in a folder began, from the folder's name
// (2026-12-20T06-35-35-277Z), in milliseconds; null when the name is not a time.
const startOf = (dir) => {
  const m = /^(\d{4}-\d{2}-\d{2})T(\d{2})-(\d{2})-(\d{2})-(\d{3})Z$/.exec(path.basename(dir));
  const ms = m ? Date.parse(`${m[1]}T${m[2]}:${m[3]}:${m[4]}.${m[5]}Z`) : NaN;
  return Number.isFinite(ms) ? ms : null;
};

// The connection failed (nothing answered), as opposed to a server that answered with an error.
const networkError = (e) => !e.status && (e.name === 'TypeError' || e.name === 'AbortError');

// deps:
//   azure, hf      the two uploaders (azure-upload.js, hf-upload.js)
//   config         { UPLOAD_URL, UPLOAD_SAS, HF_TOKEN, HF_NAMESPACE }
//   report(event)  told about every copy: { copy: 'azure', ok, seconds } and
//                  { copy: 'hf', ok, status, reason, gaveUp }
//   online()       false when the computer knows it is offline
//   reachable()    resolves true when the main store answers right now (the internet works)
//   busy(dir)      true for a folder still being written (being recorded into, or a part whose
//                  files are being finished): never touched
//   timeoutMs(dir) how long one recording's upload may take before it is stopped for now
//   graceMs        how long a stopped upload is given to end before the next one starts
function createQueue({
  azure,
  hf,
  config,
  report = () => {},
  online = () => true,
  reachable = async () => false,
  busy = () => false,
  now = () => Date.now(),
  timeoutMs = (dir) => {
    try {
      return pushTimeoutMs(fs.statSync(wavOf(dir)).size);
    } catch (_) {
      return pushTimeoutMs(0);
    }
  },
  graceMs = 30000,
  log = console,
} = {}) {
  const { UPLOAD_URL, UPLOAD_SAS, HF_TOKEN, HF_NAMESPACE } = config;
  const azureOn = () => azure.configured(UPLOAD_URL, UPLOAD_SAS);
  const hfOn = () => hf.configured(HF_TOKEN);
  // Each copy is sent on its own: a build without the Azure key still sends the Hugging Face
  // copy, and the other way round.
  const anyUpload = () => azureOn() || hfOn();

  // Folders being uploaded or waiting their turn, each with its job. One thing is sent at a
  // time (on a slow connection, parts sent side by side would only slow each other down), and
  // every waiting main copy goes before any second copy.
  const sending = new Map(); // dir -> job
  const mainJobs = [];
  const secondJobs = [];
  let pumping = false;
  const listeners = new Set();
  let root = null;
  const state = {
    uploadsOn: anyUpload(),
    sending: 0, // main copies on their way (being sent, or waiting their turn)
    secondSending: 0, // second copies on their way
    waiting: 0, // finished, and no copy of it is online yet
    secondWaiting: 0, // the main copy is online; the second copy is not yet
    lastOkAt: null, // when the last recording reached its main store (this launch)
    lastOkFor: null, // when that recording (or part) had begun
    lastError: null, // why the last main upload failed; cleared by the next success
    secondCopy: null, // { failed, last, gaveUp } while the second copy is failing
  };

  const status = () => ({ ...state, secondCopy: state.secondCopy && { ...state.secondCopy } });
  const emit = () => listeners.forEach((fn) => fn(status()));

  // A folder's main copy is online: Azure has it, or (a build without Azure) Hugging Face has it.
  const mainDone = (dir) =>
    azureOn()
      ? fs.existsSync(path.join(dir, 'azure-pushed.json'))
      : fs.existsSync(path.join(dir, 'hf-pushed.json'));

  const pendingDirs = () => {
    if (!root || !fs.existsSync(root)) return [];
    return fs
      .readdirSync(root)
      .map((id) => path.join(root, id))
      .filter((d) => !busy(d) && finished(d))
      .sort();
  };

  // Never throws: it runs inside the queue, and a throw there would stop every later upload.
  const refresh = () => {
    try {
      const dirs = pendingDirs();
      state.uploadsOn = anyUpload();
      // A stopped upload that has not ended yet is no longer counted as on its way.
      const jobs = [...sending.values()].filter((j) => !j.settled);
      state.sending = jobs.filter((j) => !mainDone(j.dir)).length;
      state.secondSending = jobs.length - state.sending;
      state.waiting = dirs.filter((d) => !mainDone(d)).length;
      state.secondWaiting = dirs.length - state.waiting;
      emit();
    } catch (e) {
      log.warn(`recording: could not read the recordings folder: ${e.message}`);
    }
  };

  const mainOk = (dir) => {
    state.lastOkAt = now();
    state.lastOkFor = startOf(dir);
    state.lastError = null;
  };

  // Second copy, in the one Hugging Face dataset. True when the local copy is no longer needed
  // for it: pushed, not set up in this build, the key or the storage refused it, or the server
  // has failed too many times while the internet works (the recording is in the main store by
  // then). With no internet it is not counted as a try: it is simply tried again. Every counted
  // failure is reported, so the team sees it (it used to be invisible: the store was full for
  // days and nobody knew).
  const pushToHuggingFace = async (dir, signal) => {
    if (!hfOn() || fs.existsSync(path.join(dir, 'hf-pushed.json'))) return true;
    const triesFile = path.join(dir, 'hf-tries.json');
    // Given up on earlier, and the main store has the recording: not tried, and not reported,
    // again. While no copy is online yet it is still tried, so the recording gets somewhere.
    const mainOnline = azureOn() && fs.existsSync(path.join(dir, 'azure-pushed.json'));
    if (mainOnline && readJson(triesFile, {}).gaveUp) return true;
    const id = path.basename(dir);
    try {
      const where = await hf.pushRecording(dir, {
        token: HF_TOKEN,
        namespace: HF_NAMESPACE,
        signal,
      });
      log.log(`recording: pushed ${id} -> ${where}`);
      // It works again. What was given up on earlier is still missing its second copy.
      if (state.secondCopy && !state.secondCopy.gaveUp) state.secondCopy = null;
      report({ copy: 'hf', ok: true });
      return true;
    } catch (e) {
      const reason = String(e.message || e).slice(0, 200);
      // Nothing answered. With no internet that says nothing about the second store, and it is
      // just tried again. When the main store does answer, the second store itself cannot be
      // reached (blocked on this network, or down): that is a failure like any other, counted
      // and reported, or the folder would wait on this computer for ever without anyone knowing.
      const unreachable = networkError(e) || !online();
      const internetWorks =
        unreachable && online() && azureOn() && (await reachable().catch(() => false));
      if (unreachable && !internetWorks) {
        log.warn(`recording: Hugging Face copy of ${id}: no connection (${reason})`);
        return false;
      }
      const tries = (readJson(triesFile, {}).tries || 0) + 1;
      const gaveUp = e.status === 401 || e.status === 403 || tries >= HF_MAX_TRIES;
      fs.writeFileSync(
        triesFile,
        JSON.stringify({ tries, last: reason, ...(gaveUp && { gaveUp }) }),
      );
      log.warn(`recording: Hugging Face copy of ${id} failed (${tries}): ${reason}`);
      state.secondCopy = {
        failed: ((state.secondCopy || {}).failed || 0) + 1,
        last: e.status ? `${e.status}` : (unreachable && 'not reachable') || 'error',
        gaveUp: gaveUp || Boolean((state.secondCopy || {}).gaveUp),
      };
      report({ copy: 'hf', ok: false, status: e.status || 0, reason, gaveUp });
      return gaveUp;
    }
  };

  // What a step of a job ends in.
  const DONE = 'done'; // nothing more to do for this folder
  const SECOND = 'second'; // the main copy is online; the second copy is still to go
  const FAILED = 'failed'; // not now; it is tried again later

  // The main copy. Also lets the folder go when there is nothing to keep, or nothing more to do.
  const mainCopy = async (dir, signal) => {
    if (!readJson(path.join(dir, 'session.json'), null) || !anyUpload()) return FAILED;
    // Stopped within a second of starting (or of a part closing): there is nothing to keep, and
    // left in place it would be tried, and fail, for ever.
    if (audioSeconds(dir) <= 1) {
      fs.rmSync(dir, { recursive: true, force: true });
      return DONE;
    }
    const azureDone = path.join(dir, 'azure-pushed.json');
    if (azureOn() && !fs.existsSync(azureDone)) {
      const started = now();
      let ok = false;
      let refusedByStore = false;
      try {
        const where = await azure.pushRecording(dir, { url: UPLOAD_URL, sas: UPLOAD_SAS, signal });
        fs.writeFileSync(azureDone, JSON.stringify({ at: new Date(now()).toISOString() }));
        ok = true;
        mainOk(dir);
        log.log(`recording: pushed ${path.basename(dir)} -> ${where}`);
      } catch (e) {
        refusedByStore = Boolean(e.status);
        state.lastError = String(e.message || e).slice(0, 200);
        log.warn(`recording: upload of ${path.basename(dir)} failed: ${state.lastError}`);
      }
      report({ copy: 'azure', ok, seconds: (now() - started) / 1000 });
      // Nothing answered: the second copy is not tried now either. When the main store answered
      // and said no (an expired key, say), the second copy still goes, so the recording is
      // somewhere online; the folder stays until the main store has it too.
      if (!ok && !refusedByStore) return FAILED;
    }
    return SECOND;
  };

  // The second copy, and letting the folder go. The local copy goes once every copy this build
  // makes is settled, and never before at least one copy is online. Otherwise it stays and is
  // tried again (when the internet is back, every few minutes, and at the next launch).
  const secondCopy = async (dir, signal) => {
    const hadSecond = fs.existsSync(path.join(dir, 'hf-pushed.json'));
    const settled = await pushToHuggingFace(dir, signal);
    const hasSecond = fs.existsSync(path.join(dir, 'hf-pushed.json'));
    // A build without Azure: Hugging Face is the main store.
    if (!azureOn() && hasSecond && !hadSecond) mainOk(dir);
    const online1 = azureOn() ? fs.existsSync(path.join(dir, 'azure-pushed.json')) : hasSecond;
    if (!online1 || !settled) return FAILED;
    fs.rmSync(dir, { recursive: true, force: true });
    return DONE;
  };

  // One step of a job. When it takes too long it is stopped and the queue moves on to the next
  // one; it is tried again later (both uploaders pick up where they left off). Resolves with how
  // the step ended; never rejects.
  const runStep = (job) =>
    new Promise((resolve) => {
      let moved = false; // the queue has moved on
      const moveOn = (outcome) => {
        if (moved) return;
        moved = true;
        resolve(outcome);
      };
      const stopper = typeof AbortController === 'function' ? new AbortController() : null;
      const timer = setTimeout(() => {
        state.lastError = 'the upload took too long';
        log.warn(
          `recording: upload of ${path.basename(job.dir)} took too long; trying again later`,
        );
        if (stopper) stopper.abort();
        setTimeout(() => moveOn(FAILED), graceMs);
      }, timeoutMs(job.dir));
      const step = job.stage === 'main' ? mainCopy : secondCopy;
      Object.assign(job, { live: true });
      Promise.resolve()
        .then(() => step(job.dir, stopper ? stopper.signal : undefined))
        .catch((e) => {
          state.lastError = String((e && e.message) || e).slice(0, 200);
          return FAILED;
        })
        .then((outcome) => {
          clearTimeout(timer);
          Object.assign(job, { live: false });
          // The queue had already moved on: only now is this folder really off the wire. Until
          // here it stayed marked as on its way, so it could not be started a second time.
          if (job.settled && sending.get(job.dir) === job) {
            sending.delete(job.dir);
            refresh();
          }
          moveOn(outcome);
        });
    });

  const settle = (job, ok) => {
    Object.assign(job, { settled: true });
    if (!job.live && sending.get(job.dir) === job) sending.delete(job.dir);
    refresh();
    job.resolve(ok);
  };

  // Works through the jobs: every main copy first, then the second copies.
  const pump = async () => {
    if (pumping) return;
    pumping = true;
    try {
      for (;;) {
        const job = mainJobs.shift() || secondJobs.shift();
        if (!job) break;
        // eslint-disable-next-line no-await-in-loop
        const outcome = await runStep(job);
        if (outcome === SECOND) {
          Object.assign(job, { stage: 'second' });
          secondJobs.push(job);
          refresh();
        } else {
          settle(job, outcome === DONE);
          // Offline: nothing else will go either. What is waiting its turn is left for later.
          if (outcome === FAILED && !online()) {
            [...mainJobs.splice(0), ...secondJobs.splice(0)].forEach((j) => settle(j, false));
          }
        }
      }
    } finally {
      pumping = false;
    }
  };

  // Send one finished recording, after any that are already on their way. Resolves true when it
  // is done with (both copies settled), false when something is left for later.
  const push = (dir) => {
    if (sending.has(dir)) return sending.get(dir).result; // already on its way
    const job = { dir, stage: 'main', live: false, settled: false };
    job.result = new Promise((resolve) => {
      job.resolve = resolve;
    });
    sending.set(dir, job);
    mainJobs.push(job);
    refresh();
    pump();
    return job.result;
  };

  // Recordings not uploaded yet (offline at the time, or the app was closed first). Tried at
  // launch, whenever the internet comes back, and every few minutes while the app is open. One
  // that fails does not hold up the ones after it.
  const pushPending = async () => {
    if (!anyUpload()) {
      refresh();
      return;
    }
    await Promise.all(pendingDirs().map((dir) => push(dir)));
  };

  return {
    setRoot(dir) {
      root = dir;
      refresh();
    },
    push,
    pushPending,
    refresh,
    status,
    subscribe(fn) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
  };
}

const ago = (ms) => {
  const min = Math.floor(ms / 60000);
  if (min < 1) return 'just now';
  if (min < 60) return `${min} min ago`;
  const h = Math.floor(min / 60);
  return `${h} h ${min % 60} min ago`;
};

// The one short line the Record bar shows about uploads, or null when there is nothing to say.
// tone: 'ok' (it is online), 'wait' (still only on this computer), 'plain'.
// since: when the recording being made began; the upload of an earlier recording says nothing
// about it.
function uploadLine(
  status,
  { recording = false, now = Date.now(), partMinutes = 10, since = 0 } = {},
) {
  if (!status) return null;
  const { uploadsOn, sending, waiting } = status;
  // While recording, "saved online" is only said of a part of this recording.
  const mine = !recording || (status.lastOkFor || 0) >= since - 1000;
  const lastOkAt = mine ? status.lastOkAt : null;
  const secondLeft = status.secondSending > 0 || status.secondWaiting > 0;
  const nothing = !recording && !sending && !waiting && !lastOkAt && !secondLeft;
  if (nothing) return null;
  if (!uploadsOn) {
    return {
      tone: 'plain',
      text: 'Kept on this computer',
      title: 'This build does not upload. Click to open the recordings folder.',
    };
  }
  const backup = secondLeft ? ' The backup copy is still to be sent.' : '';
  if (sending > 0) {
    return {
      tone: 'plain',
      text: 'Uploading…',
      title: 'Sending the recording now. Click to open the recordings folder.',
    };
  }
  if (waiting > 0) {
    return {
      tone: 'wait',
      text: `${waiting} waiting to upload`,
      title:
        'Not uploaded yet: no internet, or the upload failed. It is safe on this computer and is tried again every few minutes. Click to open the recordings folder.',
    };
  }
  if (lastOkAt) {
    return {
      tone: 'ok',
      text: `${recording ? 'Saved online' : 'Uploaded'} ${ago(Math.max(0, now - lastOkAt))}`,
      title: recording
        ? `Every ${partMinutes} minutes of the recording is uploaded while you record.${backup}`
        : `The recording is uploaded.${backup || ' Nothing is waiting on this computer.'}`,
    };
  }
  // Uploaded before this launch; only its backup copy is still on this computer.
  if (!recording) {
    return { tone: 'ok', text: 'Uploaded', title: `The recording is uploaded.${backup}` };
  }
  return {
    tone: 'plain',
    text: `Uploads every ${partMinutes} min`,
    title: `Every ${partMinutes} minutes of the recording is uploaded while you record. The rest goes up when you press Stop.`,
  };
}

module.exports = { createQueue, uploadLine, audioSeconds, startOf, HF_MAX_TRIES };
