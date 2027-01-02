import React, { useState, useRef, useCallback, useEffect, useLayoutEffect } from 'react';
import { createPortal } from 'react-dom';
import PropTypes from 'prop-types';
import { useStoreState, useStoreActions } from 'easy-peasy';

import { filterRequiredVerseItems } from '../../../navigator/shabad/utils/filter-verse-items';
import { loadBani as loadBaniRows } from '../../../navigator/utils/load-bani';
import { useNewShabad } from '../../../navigator/search/hooks/use-new-shabad';
import updateMultipane from '../../../navigator/search/utils/update-multipane';
import resultsTranslit, { resultsTranslitChoice } from '../../../common/utils/results-translit';
import { VoiceWave } from '../../../common/sttm-ui';
import { i18n } from '../../../common/i18n';
import { useAutopilotSlot } from './autopilotSlot';
import AutopilotSettingsPanel from './AutopilotSettingsPanel';
import { AutopilotSettingsToggle } from './AutopilotSettingsMenu';
import { HwCard } from './HwCheck';
import HelpLinks from './HelpLinks';
import MicAdvice from './MicAdvice';
import ModelDownload, { useModelDownload } from './ModelDownload';
import PresenceCheck from './PresenceCheck';

const anvaad = require('anvaad-js');
const { ipcRenderer, shell } = require('electron');
const banidb = require('../../../banidb');
const { slideStrings } = require('../../../common/constants/slidedb');
// In-process native engine (onnxruntime-node): no Python sidecar, no websocket.
const engine = require('../engine');
const speechChoice = require('../engine/model-choice');
const { ctcScore } = require('../engine/ctc-score');
const { SP: AcousticSP } = require('../engine/sentencepiece');
const { createRendererRetrieval } = require('../engine/retrieval/renderer-client');
const { createWarmIndex } = require('./warmIndex');
const sessionLog = require('../engine/session-log');
// Opt-in recording of what Autopilot hears (Settings > Other Options), on this computer only.
// Made on first use: where there is no user-data folder (some tests) nothing is recorded.
let audioRecorderMade = null;
const audioRecorder = {
  get() {
    if (audioRecorderMade) return audioRecorderMade;
    const dir = sessionLog.logDir();
    if (!dir) return null;
    // eslint-disable-next-line global-require
    const { createRecorder } = require('../engine/recorder');
    // eslint-disable-next-line global-require
    audioRecorderMade = createRecorder({ root: require('path').join(dir, 'recordings') });
    return audioRecorderMade;
  },
  push(pcm, sampleRate, meta) {
    const recorder = this.get();
    return recorder ? recorder.push(pcm, sampleRate, meta) : false;
  },
  stop() {
    if (audioRecorderMade) audioRecorderMade.stop();
  },
};
const { createBoard, mergeTranscript, switchProgress } = require('./liveBoard');
const { createShelf } = require('./candidateShelf');
const { installDemoAudio } = require('./devAudio');
const { vfAnalytics, createRunStats } = require('./vfAnalytics');
const { createPresence } = require('./presence');

// Is somebody watching? (presence.js). Developers: VF_PRESENCE_S=30 asks after 30 s, and counts as
// unanswered 30 s later (and shakes after 30 s more).
const PRESENCE_TEST_MS = Number(process.env.VF_PRESENCE_S) * 1000 || undefined;
const PRESENCE_TICK_MS = PRESENCE_TEST_MS ? 1000 : 10000;
const PRESENCE_FIX_MS = 45000; // how long "Fix it" keeps saying what to do
const presence = createPresence({
  askAfterMs: PRESENCE_TEST_MS,
  akhandAskAfterMs: PRESENCE_TEST_MS,
  noticeAfterMs: PRESENCE_TEST_MS,
  onOutcome: (how, seconds) => vfAnalytics.track('vf_presence', { label: how, value: seconds }),
});

/* global __recordRoute -- set by the benchmark only */
installDemoAudio(); // developer demos only (VF_DEMO_WAV); a no-op otherwise
const shadowBus = require('../shadow/bus');
const { diag } = require('../shadow/diag');
const {
  SHADOW_BUILD,
  SHADOW_CPU_PAUSE,
  SHADOW_CPU_RESUME,
  VF_FEATURE_VERSION,
} = require('../shadow/config');
const os = require('os'); // eslint-disable-line import/order
const fs = require('fs'); // eslint-disable-line import/order
const path = require('path'); // eslint-disable-line import/order

// Shadow mode (tester builds): Voice-Follow runs with no panel and never touches the
// screen; each thing it would show goes to the shadow bus, which scores it live against
// what the sevadaar shows by hand. These stand in for the screen actions.
const shadowSetVerse = (verseId) => shadowBus.system({ verseId });
const shadowNoop = () => {};
const shadowOpen = (shabadId, verseId) => shadowBus.system({ shabadId, verseId });
// Stands in for updatePane('bani', id, verseId): the Bani Voice-Follow would open.
const shadowOpenBani = (kind, baniId, verseId) =>
  shadowBus.system({ bani: baniId, shabadId: null, verseId: verseId ?? null, slide: null });
// Busy fraction of all cores between two os.cpus() samples (works on Windows too,
// where os.loadavg() is always 0).
const cpuSample = () =>
  os.cpus().reduce(
    (a, c) => {
      const t = c.times;
      const total = t.user + t.nice + t.sys + t.idle + t.irq;
      return { idle: a.idle + t.idle, total: a.total + total };
    },
    { idle: 0, total: 0 },
  );

// Warm model: load the speech model (ONNX session + the ~1-2 s performance self-test) in
// the background once per window, after the index is up or when the Autopilot tab is first
// shown, so Start never pays it. Idle priority, and not while the computer is busy (same
// bar as the hidden run's CPU guard). Only when the model that runs is already here.
const WARM_MODEL_DELAY_MS = 2000;
// A busy computer gets up to a minute of grace, then the model loads anyway (a Start would
// load it in the foreground otherwise). os.cpus() can read as fully busy inside a sandboxed
// renderer, so the guard delays the load; it never cancels it.
const WARM_MODEL_BUSY_RETRY_MS = 30000;
const WARM_MODEL_BUSY_RETRIES = 2;
let modelWarm = 'idle'; // 'idle' | 'scheduled' | 'done'
const atIdle = (fn) => {
  if (typeof window !== 'undefined' && window.requestIdleCallback) {
    window.requestIdleCallback(fn, { timeout: 5000 });
  } else {
    setTimeout(fn, 0);
  }
};
const warmModel = (delayMs = WARM_MODEL_DELAY_MS) => {
  if (modelWarm !== 'idle') return;
  if (!engine.isReady() || (engine.isLoaded && engine.isLoaded())) return;
  modelWarm = 'scheduled';
  const attempt = (tries) => {
    const a = cpuSample();
    setTimeout(() => {
      const b = cpuSample();
      const dt = b.total - a.total;
      const busy = dt > 0 ? 1 - (b.idle - a.idle) / dt : 0;
      if (busy > SHADOW_CPU_PAUSE && tries < WARM_MODEL_BUSY_RETRIES) {
        setTimeout(() => attempt(tries + 1), WARM_MODEL_BUSY_RETRY_MS);
        return;
      }
      atIdle(() => {
        const t0 = Date.now();
        engine.ready().then(
          () => {
            modelWarm = 'done';
            diag(`vf model warm in ${Date.now() - t0} ms (cpu busy ${Math.round(busy * 100)}%)`);
          },
          (e) => {
            modelWarm = 'idle'; // Start will try again and show the error itself
            diag(`vf model warm failed: ${(e && e.message) || e}`);
          },
        );
      });
    }, 1000);
  };
  setTimeout(() => attempt(0), delayMs);
};

// One warm retrieval index per window (warmIndex.js): built once the Gurbani database is
// ready, kept across Start/Stop, rebuilt only when the database changes or a build failed.
// The build time goes to errors.log so a slow machine shows in a tester's data.
const warmIndex = createWarmIndex({
  create: () => createRendererRetrieval(ipcRenderer),
  onReady: ({ ms, rows }) => {
    diag(`vf retrieval index ready in ${ms} ms (${rows} pangtis)`);
    if (SHADOW_BUILD && shadowBus.active()) shadowBus.note({ type: 'vf_retrieval_ready', ms });
    warmModel();
  },
  onError: (error, { ms }) => {
    const message = (error && error.message) || String(error);
    diag(`vf retrieval prepare failed after ${ms} ms: ${message}`);
    vfAnalytics.error('retrieval_prepare_failed');
    if (SHADOW_BUILD && shadowBus.active()) {
      shadowBus.note({ type: 'vf_retrieval_failed', stage: 'prepare', error: message });
    }
    warmModel();
  },
});
// The index worker reads these two files (engine/retrieval/read-corpus.js). Until the first
// database download has put them in place there is nothing to build; the download's
// 'sttm-database-updated' event (desktop_scripts.js) starts the build then.
const DATABASE_FILES = ['sttmdesktop-evergreen-v2.realm', 'realm-schema-evergreen.json'];
const databaseFilesPresent = () => {
  try {
    // eslint-disable-next-line global-require
    const dir = require('@electron/remote').app.getPath('userData');
    return DATABASE_FILES.every((f) => fs.existsSync(path.join(dir, f)));
  } catch (_) {
    return true; // outside Electron (tests): let the build itself decide
  }
};
const WARM_INDEX_DELAY_MS = 1500; // after the window's first paint

// heardForComparing: heard text only. A pangti is compared through a Compared view: kept exactly
// as the database gives it, with spaces, dandas and numbers skipped while comparing
// (engine/compared.js).
const { partialRatio } = engine;
const {
  Compared,
  ComparedJoin,
  sameCompared,
  hashCompared,
  heardForComparing,
  isIgnored,
  wordsOf,
} = require('../engine/compared');

// Pure, unit-tested switch/display policy (see switchPolicy.js + .test.js).
const {
  nextSwitchWins,
  nextEmptyStreak,
  maxLineScore,
  bestLineMatch,
  orderFreeLineScore,
  sameGurbani,
  switchConfirmNeeded,
} = require('./switchPolicy');
const { screenTakenByCeremony } = require('./autopilotScreen');
// Banis followed at a longer length than the user's (Rehras, Aarti, Sohila), unit-tested in
// baniLength.test.js.
const {
  REHRAS_BANI,
  AARTI_BANI,
  SOHILA_BANI,
  BANI_MIN_LENGTH,
  baniLengthFor,
  readRuleMayOpen,
  isBhogAfterSalokM9,
  nextAfterBani,
} = require('./baniLength');
// Respecting the sevadaar's line moves (tag / adopt / hold), unit-tested in lineRespect.test.js.
const { createLineRespect, lineOfVerse } = require('./lineRespect');
// Waheguru Simran heard (the not-Gurbani slide and the lock gate), unit-tested in simran.test.js.
const {
  createSimran,
  noteHeard: noteSimran,
  simranStep,
  simranNow,
  simranHeard,
  simranGone,
  waheguruLine,
  hasWaheguru,
  mostlyWaheguru,
  simranOver,
  skipAtLock,
  countSimran,
  callNow,
  besideCall,
  fatehLine,
} = require('./simran');
// Guru Sahibaan's names said with Dhan: the slide of that name, unit-tested in guruNames.test.js.
const {
  isOurText,
  ourSlideSays,
  nameIn,
  besideName,
  createGuruNames,
  noteNames,
  guruNow,
  guruListed,
  namePicked,
  namesOver,
  wahegurusTurn,
  hasGuruName,
  nameOfVerse,
  isNameOfVerse,
  noteSaid,
  nameJaap,
  nameKept,
  PASSING_MS,
  nameHeardLast,
  sharesNameWords,
} = require('./guruNames');
// The slide in the pauses of a diwan: is a voice heard, and how long the last pangti stays first.
const { voiceHeard, pausePick, pauseOver, otherSung } = require('./pauseSlide');
// Someone speaking (katha, an announcement): the slide before the 30 s katha check, unit-tested in spoken.test.js.
const {
  spokenAtLock,
  spokenOn,
  spokenOver,
  spokenSlide,
  kathaMove,
  kathaRead,
  kathaBack,
} = require('./spoken');
const { createPaathVoice } = require('./paathVoice');
const {
  PROBATION_MS,
  ardasEnded,
  ardasSeen,
  endsArdas,
  startProbation,
  moveProbation,
  probationPassed,
  afterArdas,
  readOn: heldReadOn,
  noteNextMove,
  ardasReadOn,
  ardasCheckOver,
  ardasGoesOn,
  holdRaised,
  keptByLock,
} = require('./ardasHold');
const { elapse: pcElapse, addHit: pcAddHit } = require('./panktiCumulation');
const { elapse: fragElapse, step: fragStep } = require('./fragmentConfirm');
const { readPangti, shownText, shownWords } = require('./shownPangti');

// maxLineScore lives in ./switchPolicy (same implementation, unit-tested there)
// so the benchmarked length-penalty math is shared, not duplicated.

// Best match against only the lines NEAR a cursor (a band [cursor-back, cursor+ahead]).
// Used to score the CURRENT shabad from where we actually are, so a coincidental
// match to a distant line can't keep the current shabad artificially ahead of a real
// new one. Falls back to the global max when the cursor is unknown.
function cursorLineScore(heard, linesCompared, cursor, back, ahead) {
  if (!heard || !linesCompared || !linesCompared.length) return 0;
  if (cursor == null || cursor < 0) return maxLineScore(heard, linesCompared);
  const lo = Math.max(0, cursor - back);
  const hi = Math.min(linesCompared.length - 1, cursor + ahead);
  let best = 0;
  for (let i = lo; i <= hi; i += 1) {
    const ln = linesCompared[i];
    if (ln) {
      const s = partialRatio(heard, ln) / 100;
      if (s > best) best = s;
    }
  }
  return best;
}

// "First letter anywhere" search — the primitive used to identify a shabad from
// the Gurmukhi first-letters of what's being sung (matches banidb's FirstLetterStr).
const { FIRST_LETTERS_ANYWHERE } = banidb.CONSTS.SEARCH_TYPES;
const FIRST_LETTERS_START = banidb.CONSTS.SEARCH_TYPES.FIRST_LETTERS; // BEGINSWITH

// Blind auto-detect tuning. We build a first-letter query from the trailing part
// of the running transcript, preferring the most specific window that still hits,
// then vote across windows so one misheard letter doesn't decide the lock.
const DETECT_MIN_LETTERS = 4; // need at least this many first-letters to search
// The recognizer mishears the odd letter, and FirstLetterStr search is an exact
// contiguous CONTAINS — so one wrong letter kills a long window. Instead we slide
// several shorter n-grams across what we've heard and vote: clean fragments still
// hit the right shabad even when a neighbour letter is wrong. Longer grams are
// more specific, so they carry more weight.
const GRAM_SIZES = [8, 6, 5, 4]; // contiguous first-letter windows to slide (down to 4)
const DETECT_MAX_GRAMS = 16; // cap queries per decode (realm search is cheap, but bound it)
const DETECT_VOTE_DECAY = 0.8; // fade old evidence so a new shabad can overtake
const DETECT_STABLE = 2; // leader must hold this many decodes before auto-select
// Confidence = the leader's SEPARATION from the runner-up: best / (best + second).
// (Share-of-all-candidates looks tiny because short first-letters are ambiguous —
// dozens of shabads collect a few votes each, diluting the leader's slice.)
// 0.65 ≈ leader roughly 2x the runner-up.
const AUTO_LOCK_CONF = 0.5; // separation needed to auto-select
const DETECT_MIN_EVIDENCE = 8; // leader must have this much absolute vote weight too
const DETECT_TOP_N = 3; // how many candidates to surface in the UI
// A shabad that BEGINS with what's being sung is a much stronger signal than one
// that merely contains it, so start-anchored hits carry extra weight.
const START_MATCH_WEIGHT = 12;

// Autopilot gates. Design: the first-letter detector is a fast, noisy PROPOSER
// (high recall — catch that a different shabad might be starting), and the switch
// itself is judged ACOUSTICALLY (high precision — does the recent audio actually
// match the candidate's lines better than the shabad we're on?). This separation
// is what makes switching both fast and reliable, and lets the first lock be
// permissive (a wrong lock self-corrects: the correct shabad simply wins the
// acoustic comparison and we switch to it).
const AP_LOCK_MIN_LETTERS = 5; // a small phrase is enough to lock the FIRST shabad
const AP_LOCK_STABLE = 1; // hold the lead this many decodes before the first lock
// The FIRST lock needs a clear full-text leader: many shabads share a line (e.g.
// "charan kamal rid antar dhaare" is in both 1452 and 4590), and a near-tie is a
// coin flip that then costs ~40 s to undo. Level 2 benchmark: every correct first
// lock had a margin >= 0.12 over the runner-up; the one wrong lock had 0.00.
const AP_LOCK_TEXT_MARGIN = 0.06;
// First-lock line evidence: two different verses of the Shabad, or one decisive decode
// (anchor). The panel's progress uses the same gate, so it only reaches 100% when a lock can
// fire (without it the bar stops at 70%). A one-verse route was tried for kirtan that dwells on
// one pangti (Fremont first locks 105 -> 40 s) but wrong-locked a Sep 27 Aarti clip (3732 for
// 8875) that no text-only check separated; it needs an independent (acoustic) check first.
const lineEvidenceOk = (c) => c.anchor || c.verses.size >= 2;
const VOTE_CAP = 60; // clamp votes so a long shabad can't become impossible to switch away from
// The recognizer WINDOW is a two-sided lever, so autopilot uses a DIFFERENT one
// per phase (goal: each capability as good as its dedicated feature):
//  - SEARCHING: identifying a shabad from scratch wants as much context as
//    possible, so use the SAME 10s window the standalone auto-detect uses. This
//    makes autopilot's initial detection identical to that feature — no regress.
//  - FOLLOWING: a long window keeps several seconds of the PREVIOUS shabad's
//    audio, so a switch only wins the acoustic test once the window refills
//    (~15s — the slow-switch bug). A short window (~4s ≈ one sung line) lets the
//    new shabad take over quickly. Offline-tuned on concatenated benchmark
//    shabads: WIN=4/HOP=0.5 gives ~3-7s switch latency at 100% recall / 0 false
//    switches. (Offline concatenated-shabad benchmark; audio harness not shipped.)
const AP_SEARCH_WIN_S = 10; // recognizer window while SEARCHING (matches standalone detect)
// Kept at 4 after cross-voice validation: a shorter FOLLOW window (3) helped a
// second raagi's stream but REGRESSED the primary 86-min stream (erroneous 13.2->14.9,
// recall 85->83) and was ~a wash on the 9s stress stream — not voice-agnostic, so 4 stays.
const AP_FOLLOW_WIN_S = 4; // recognizer window while FOLLOWING (fast switching)
// A read Bani's sync tier (engine/pace) holds only while the reading moves on: no
// follower move or Autopilot decision for this long, and the fast schedule comes back.
const READ_TIER_IDLE_MS = Number(process.env.VF_READ_TIER_IDLE_MS) || 10000;
const AP_REC_HOP_S = 0.5; // recognizer decode hop while in autopilot
// Audio the engines have not consumed yet is a backlog: recognised text (and the screen)
// is that far behind the room. On a computer that decodes slower than real time it
// would grow without limit (5-10 s per minute at a Gurdwara PC, 50-84 s by the end of a
// Bani) and only a Stop/Start cleared it. Past this bound every chunk still waiting is
// handed to the engines in ONE push: their sliding windows stay contiguous (no audio is
// dropped, so no spliced window can match a wrong page) and each decodes once, on the
// newest window, instead of once per hop over audio that is already stale.
const AUDIO_BACKLOG_S = 1.0;
const AUDIO_BACKLOG_NOTE_MS = 10000; // backlog events at most this often

// Acoustic switch test (runs while following). Each recognizer decode we score the
// recent decoded audio against the CURRENT shabad's lines and against a proposed
// DIFFERENT candidate's lines. A candidate only counts as "winning" when it beats
// the current shabad by a clear margin AND matches well in absolute terms; a few
// consecutive wins commit the switch.
const SWITCH_CAND_MIN_VOTES = 6; // detector interest before we bother acoustic-testing a candidate
const SWITCH_HYP_SLICE = 35; // chars of recent decoded audio to score (≈ the current line, not older shabad)
// Precision gate (offline-tuned): a real shabad change scores the new shabad ≥0.67
// with a ≥0.33 margin over the current one, while a borderline confusion (a shared
// closing phrase between two shabads) tops out around 0.60 / 0.20 margin. These
// thresholds sit cleanly between the two, so real switches pass and the confusion
// is rejected — without needing slower confirmation (offline confusion-pair
// benchmark; harness not shipped).
const SWITCH_ACOUSTIC_MIN = 0.75; // candidate must match the recent audio at least this well
// Ardas: the projector shows the Waheguru slide instead of a stale or wrong pangti while the
// Ardas is said, and Autopilot holds there. Only Ardas, recognised by its own pangtis, puts the
// slide up (NG_ARDAS_SHABADS); the Shabad heard again for NG_BACK_MS without a break (so
// one quoted pangti does not bring it back) takes it down. A new Shabad starting is the switch
// judge's (and its seeking slide's).
const NG_FIT = 0.55; // a decode fits the Shabad on screen at this score (laptop-mic kirtan: 0.5-0.6)
const NG_BACK_FIT = 0.6; // ...and at this score it counts towards taking the slide down
// Recent decodes and classifier windows are kept this long.
const NG_TALK_MS = 20000;
// The speech-music classifier (engine/speech-music, when it is loaded) judges each 2 s window
// of audio: plainly spoken, sung, or neither (the sangat reciting the Ardas pauri together is
// neither). Without it nothing can tell when singing returns, so no hold is ever started.
const NG_SM_WINDOW_S = 2;
// (Soft background music up to 0.3 still counts as plain speech; kirtan sits well above.)
const ngPlainSpeech = (r) => r.speech >= 0.3 && r.singing < 0.15 && r.music < 0.3;
// (Chanting-style speech carries some singing score too: it counts as sung only when the
// singing outweighs the speech. Never both: plain speech over soft music is not singing.)
const ngSung = (r) =>
  !ngPlainSpeech(r) && (r.music >= 0.25 || (r.singing >= 0.15 && r.singing >= r.speech));
// Hold: once Ardas is recognised, Autopilot keeps the Waheguru slide and chooses nothing else
// until singing returns (the classifier hears kirtan or paath sung together), a Shabad is read
// out strongly (a Hukamnama; only after NG_ARDAS_MIN_MS), the sevadaar picks a Shabad or clears
// the slide, or the failsafe cap. The panel says Autopilot is on and holding the slide.
const NG_ARDAS_MIN_MS = 20000; // an Ardas hold is never ended within this (the pauri itself)
const NG_SUNG_END = 4; // classifier windows of singing in a row that end the hold (about 8 s)
const NG_HOLD_MAX_MS = 10 * 60 * 1000; // failsafe: no hold outlasts this
// A reading that ends a hold matches the same Shabad strongly again this much later (one
// quoted pangti is not a reading; a Hukamnama read aloud goes on pangti after pangti).
const NG_READ_AGAIN_MS = 4000;
// After the Ardas, a Shabad the switch judge commits to (its usual bar) ends the hold at once
// when it matches this clearly, otherwise when it is committed again NG_READ_AGAIN_MS later.
const NG_HOLD_EXIT_SCORE = 0.85;
// During the Ardas itself: ardasHold.js.
// ...and the Shabad from before the Ardas only when the audio matches its lines this well.
const NG_BEFORE_FIT = 0.8;
// Katha or an announcement (see ngTalkOk): over every NG_TALK_W window for NG_TALK_TRIG in a
// row, a voice is there (NG_TALK_VOICED of the classifier windows), little singing or music
// (NG_TALK_SUNG), the follower has not moved on, almost no decode fits the Shabad on screen
// (NG_TALK_FIT_SHARE), and the heard text matches no pangti in the whole index (a whole-index
// score of NG_RET_HI in at most NG_RET_SHARE of the probes; kirtan and paath, even mis-heard,
// keep matching lines, Punjabi prose does not). Thresholds from 4.7 h of real diwan recordings
// (the longest katha-like stretch on any kirtan or paath clip is 19 s) and 1 h of katha from
// five kathavachaks. The owner chose 30 s (Oct 27) over the first 90 s.
const NG_TALK_W = 30000;
const NG_TALK_TRIG = 30000;
const NG_TALK_VOICED = 0.6;
const NG_TALK_SUNG = 0.3;
const NG_TALK_FIT_SHARE = 0.1;
const NG_RET_HI = 0.3;
const NG_RET_SHARE = 0.1;
const NG_TALK_MIN_WINDOWS = 10;
const NG_TALK_AFTER_LOCK_MS = 20000; // a Shabad just found is being sung: no katha check yet
// Under Akhand Paath following (or any reading the follower is in), the reading must have
// stopped this long (no line moved on, nothing found) before katha is considered at all.
const NG_TALK_SEQ_QUIET_MS = 45000;
// ...and the heard text must match the index even less: a reading the follower has lost still
// retrieves pangtis at 0.25-0.38 (studio Sehaj Paath), Punjabi prose stays below 0.25.
const NG_RET_HI_READ = 0.25;
const NG_TALK_PROBATION_MS = PROBATION_MS; // a Shabad found during katha must move on, or it was a quote
// For NG_TALK_RECENT_MS after a katha hold ended (a quoted Shabad read out for a few lines), the
// katha only has to be heard again for NG_TALK_RETRIG, not the full NG_TALK_TRIG.
const NG_TALK_RECENT_MS = 180000;
const NG_TALK_RETRIG = 20000;
const NG_ARDAS_RECENT_MS = 120000; // a hold raised again this soon after an Ardas hold is the Ardas
const NG_RET_TEXT_MS = 8000; // heard text probed against the index: the last this much
const NG_RET_EVERY_MS = 1500;
const NG_KEEP_MS = Math.max(NG_TALK_MS, NG_TALK_W) + 5000; // classifier windows, decodes kept
// No Simran slide while the Shabad on screen fitted this recently. A Shabad with ਵਾਹਿਗੁਰੂ in its own
// pangtis (the Bhatt Swaiye's refrain) sounds like Simran while it is sung, so it keeps the long wait.
// Any other Shabad cannot be mistaken for Simran: NG_SIMRAN_WAIT_MS (0 = NG_SIMRAN_FIT_MS for all), and
// a transcript that is mostly Waheguru does not count as that Shabad heard again.
const NG_SIMRAN_FIT_MS = 90000;
const NG_SIMRAN_WAIT_MS = 10000;
// Such a Shabad does not wait even that long once about this many Waheguru were heard in a row (owner,
// Dec 27 2026: Simran in the middle of kirtan, 7 or more in a row), NG_SIMRAN_ROW_FIT_MS after it was
// last sung. Its pangti sung again takes the slide down after NG_SIMRAN_BACK_MS.
const NG_SIMRAN_ROW = 7;
const NG_SIMRAN_ROW_FIT_MS = 2500;
const NG_SIMRAN_BACK_MS = 1500;
const NG_NAME_ALONE_MS = 12000; // as long as a name is looked for (NAME_W in guruNames.js)
const NG_NAME_FIT = 0.7; // a transcript that matches the name's slide this well is the name
const NG_NAME_WAHEGURU_ROW = 3; // this many Waheguru in a row after a Guru Sahib's name: the Waheguru slide again
// The slides of the Dhan Guru buttons (Insert pane), in their order.
const guruSlide = (guru) => slideStrings.dhanguruStrings[guru].gurmukhi;
// The Fateh said aloud (simran.js): the Waheguru slide NG_FATEH_WAIT_MS after it, when nobody is
// singing (the speech-music classifier) and the Shabad on screen has not been sung or read again
// since; not once it is NG_FATEH_KEEP_MS old. (A ragi says it mid-kirtan too: Renton rn56, where
// the slide stayed up over the kirtan going on.)
// NG_FATEH_SLIDE (Dec 26 2026, the owner: stay on the last pangti; 1 = as before): 0 = the Fateh puts no
// slide up. See CALL_HOLD.
const NG_FATEH_SLIDE = 0;
const NG_FATEH_WAIT_MS = 2000;
const NG_FATEH_KEEP_MS = 15000;
// Silence: no Gurbani heard (nothing fits the Shabad on screen, the follower has not moved on,
// nothing found) and the room silent, no instrument and no voice, for NG_QUIET_MS (at most
// NG_QUIET_LOUD_S of sound: a cough, a door). Silent = within NG_QUIET_FLOOR x the room's own
// background noise (its quiet moments in the last NG_FLOOR_MS), never above a quarter of the
// Gurbani's loudness. NG_QUIET_SOHILA_MS after Sohila Sahib, the end of the day. On 16 h of
// Gurdwara Sahib recordings it went up 1 to 2.5 min after the diwan ended, and mid-diwan almost
// only in gaps after a Shabad or Bani was done. The Waheguru slide goes up instead of the last
// pangti. No hold: the next Shabad heard or found takes it down as usual.
const NG_QUIET_MS = 45000;
const NG_QUIET_SOHILA_MS = 30000;
const NG_QUIET_LOUD_S = 2;
const NG_QUIET_FLOOR = 3;
const NG_FLOOR_MS = 600000;
const NG_FLOOR_BUCKET_MS = 5000;
// Ardas begins (super respectfully) with the pauri "ਤੂ ਠਾਕੁਰੁ ਤੁਮ ਪਹਿ ਅਰਦਾਸਿ" (Sukhmani Sahib,
// Ang 268: Shabad 906, verses 11825-11834) and the first pauri of Vaar Sri Bhagauti Ji
// (Shabad 7738, verses 80058-80063: not its headings, ੴ ਵਾਹਿਗੁਰੂ ਜੀ ਕੀ ਫਤਹ is also the Fateh
// said before any announcement). Heard outside a Sukhmani Sahib or Akhand Paath reading and
// not sung as kirtan, it is Ardas.
const NG_ARDAS_SHABADS = { 906: null, 7738: [80058, 80063] };
// Either Ardas Shabad, any line of it (the Vaar beyond the first pauri included).
const ngArdasShabad = (id) => Object.prototype.hasOwnProperty.call(NG_ARDAS_SHABADS, id);
// The headings of Vaar Sri Bhagauti Ji (ੴ ਵਾਹਿਗੁਰੂ ਜੀ ਕੀ ਫਤਹ ... ਪਉੜੀ, verses 80053-80057): the
// same words as the Fateh said before an announcement. Spoken, they are never a switch to the
// Vaar (and never end an Ardas hold).
// A heading line that is the Fateh itself (ੴ ਵਾਹਿਗੁਰੂ ਜੀ ਕੀ ਫਤਹ, at the top of many compositions):
// heard in an announcement's opening Fateh, it is never a Shabad being sung or read.
const NG_FATEH_LINE = 'ਵਾਹਿਗੁਰੂਜੀਕੀਫਤਹ';
// The pangti is read in place through a Compared view (spaces and dandas skipped while
// comparing); no changed copy of it is made.
const NG_FATEH_CODES = Array.from(NG_FATEH_LINE, (ch) => ch.codePointAt(0));
const ngFatehLine = (c) => {
  try {
    const v = new Compared(anvaad.unicode(c.verse));
    if (v.length > NG_FATEH_CODES.length + 4) return false;
    for (let s = 0; s + NG_FATEH_CODES.length <= v.length; s += 1) {
      let k = 0;
      while (k < NG_FATEH_CODES.length && v.code(s + k) === NG_FATEH_CODES[k]) k += 1;
      if (k === NG_FATEH_CODES.length) return true;
    }
    return false;
  } catch (_) {
    return false;
  }
};
const ngFatehMarker = (c) =>
  !!c &&
  ((c.shabadId === 7738 && c.verseId != null && c.verseId >= 80053 && c.verseId <= 80057) ||
    (typeof c.verse === 'string' && ngFatehLine(c)));
const ngArdasMarker = (c) => {
  if (!c || !ngArdasShabad(c.shabadId)) return false;
  const span = NG_ARDAS_SHABADS[c.shabadId];
  return !span || c.verseId == null || (c.verseId >= span[0] && c.verseId <= span[1]);
};
const NG_BACK_MS = 3500; // (8 decodes at the 0.5 s hop: longer than one quoted pangti)
const NG_FOLLOW_CONF = 0.6; // a follower fix counts as Gurbani only when it moves on this surely
const SWITCH_ACOUSTIC_MARGIN = 0.2; // ...and beat the current shabad by at least this much
// Length-aware penalty applied to the CANDIDATE score only (the current shabad is
// scored by cursorLineScore, which we leave untouched so it stays strong). A proposed
// switch to a shabad whose only match is a short line contained in the hyp is
// discounted. 15 chars ≈ a few Gurmukhi words; validated to cut erroneous switches
// with no recall loss (see maxLineScore comment; validated on the offline
// sung-kirtan benchmark, harness not shipped).
const SWITCH_CAND_MIN_LINE_CHARS = 22;
// 3 net winning decodes — the knee on the 86-min real-kirtan switch benchmark
// (offline 86-min sung-kirtan benchmark; harness not shipped), ranked by a UX
// metric that splits "wrong" into STALE
// (still showing the previous shabad — a graceful late switch) vs ERRONEOUS (jumped
// to an unrelated shabad — the jarring failure to avoid). Over the full 86min:
//   CONFIRM=2: on-correct 68.3%  erroneous 20.6%  (thrashes: 159 false switches)
//   CONFIRM=3: on-correct 68.9%  erroneous 13.2%  (52 false)   <- best on both axes
//   CONFIRM=4: on-correct 63.4%  erroneous 13.1%  (32 false)
// Going 3->4 cuts the false-switch COUNT but buys ~zero erroneous-TIME (the extra
// suppressed switches were brief); it only adds latency/stale, dropping on-correct
// 5.5pts. So 3 minimizes jarring wrong jumps AND maximizes time on the right shabad.
// CROSS-VALIDATED (2026-09, on-correct/stale/erroneous): CONFIRM=3 is the only value
// that is never worst across all three real-kirtan regimes —
//   86-min live (voice A):        69 / 18 / 13
//   51-shabad ~45s (voice B):     74 / 11 / 15
//   9s rapid-switch stress test:  35 / 38 / 27  (fails to STALE, not ERRONEOUS)
// CONFIRM=4 looked good on long clean 45s segments but COLLAPSES under rapid switching
// (misses switches: recall 68->60%), so raising it is not safe. The 9s stress ceiling
// (~35% on-correct) is latency-bound (react time ~4-5s vs 9s dwell), not tunable.
const SWITCH_CONFIRM = 3; // consecutive winning decodes needed to commit a switch
// Windowed switch confirmation: a candidate's wins count over the last SWITCH_WIN_WINDOW seconds, kept
// per candidate across decodes where another candidate leads, instead of SWITCH_CONFIRM wins in a row.
// 0 = consecutive (today). Ported from b3048.
const SWITCH_WIN_WINDOW = 0;
// Span rule (fork B, Nov 4 2026): overlapping 10 s windows hear the same phrase several times, so
// consecutive judge wins can all come from one quoted line. A judge commit needs its winning
// decodes to cover SWITCH_SPAN_LINES distinct pangtis of the candidate, or to keep winning for
// SWITCH_SPAN_S seconds on one pangti. 0 = off (today).
const SWITCH_SPAN_S = 3;
// SWITCH_YOUNG_S (Dec 1 2026, Sravaani v2 trial): > 0 = for this many seconds after a Shabad comes on screen, the
// switch judge uses the SWITCH_YOUNG_* thresholds and skips the span rule, so a fresh lock on the wrong Shabad is
// left quickly, while a Shabad that has stayed on screen keeps the tighter rules. 0 = off (today's behaviour).
const SWITCH_YOUNG_S = 60;
const SWITCH_YOUNG_BANI = 1; // 0 = the young-Shabad rule does not apply while the screen shows a Bani
const SWITCH_YOUNG_ACOUSTIC_MIN = 0.65;
const SWITCH_YOUNG_ACOUSTIC_MARGIN = 0.15;
const SWITCH_YOUNG_STRONG_MIN = 0.8;
const SWITCH_SPAN_LINES = 2;
// SWITCH_SPAN_PAATH_SEQ (Nov 6 2026, Akhand Paath practice clips): 0 = no span hold while Akhand Paath is followed in
// sequence (paathSeq on): the reading moves on to the next Shabad in Ang order, and the hold kept the previous Shabad on
// screen 4-7 s at every crossing (shipped crosses in ~1 s). 1 = the span rule applies here too (as before).
const SWITCH_SPAN_PAATH_SEQ = 1;
// SWITCH_SPAN_SEQ_NEXT_VERSES (Nov 6 2026, Akhand Paath practice clips: the 4-7 s lag happens at crossings before
// Akhand Paath following has started, so SWITCH_SPAN_PAATH_SEQ alone misses them): > 0 = also no span hold when the
// candidate's line comes right after the current Shabad in Gurbani order (its verse id is past the current Shabad's
// last verse id by at most this many). Reading on into the next Shabad needs no proof that it is not a quoted line.
// Compares verse ids only (no text). 0 = off.
const SWITCH_SPAN_SEQ_NEXT_VERSES = 0;
const SWITCH_SPAN_BANI = 0; // 0 = skip the span rule on a Bani: the screen shows a Bani, a Shabad of a pooled Bani (Aarti,
// Jaap), or a Shabad opened within SWITCH_SPAN_BANI_AFTER_S of a Bani being on screen (moves inside Aarti, Asa di Vaar)
const SWITCH_SPAN_BANI_AFTER_S = 60;
// Only medley Banis whose singers jump between pieces; Japji, Anand, Rehras are sung as Kirtan in order and keep the rule.
const SWITCH_SPAN_BANI_IDS = [22, 4]; // Aarti, Jaap Sahib
// SWITCH_SPAN_ASA (Dec 2 2026, Sravaani v2 trial; 0 = off, today's behaviour): 1 = the span rule is also skipped while
// the screen shows Asa Di Vaar (Bani 90), or a Shabad opened within SWITCH_SPAN_BANI_AFTER_S of it being on screen, so
// the Shabads sung between its Pauris open as quickly as they do without the span rule. Nothing else about the Bani
// changes (it is not treated as a pooled Bani). 2 = as 1, and the switch judge also uses the SWITCH_YOUNG_* thresholds there.
const SWITCH_SPAN_ASA = 3;
const SWITCH_SPAN_ASA_BANI = 90;
// SEEK_ASA (Dec 2 2026, off by default): 1 = SEEK_BANI_EXEMPT does not apply while Asa Di Vaar (Bani 90) is on screen
// (Shabads are sung between its Pauris, so the seeking slide is right there); 2 = also today's 2-win trigger there.
const SEEK_ASA = 0;
// Aarti mode (Nov 4 2026): inside a medley Bani above (on screen, a Shabad that is one of its pieces, or within
// SWITCH_SPAN_BANI_AFTER_S of it), follow by its own rules. All 0 = today's behaviour.
// AARTI_NO_SEEK: 1 = no Waheguru seeking slide while inside it.
const AARTI_NO_SEEK = 1;
// Seeking-slide knobs (Nov 4 2026, sravaani-loss-diagnosis.md): with Sravaani the Waheguru seeking slide stayed up for
// 20-70 s over the right Shabad, because it only came down when the current Shabad scored >= SWITCH_ACOUSTIC_MIN by
// SWITCH_ACOUSTIC_MARGIN. All 0 = today's behaviour.
// SEEK_QUIET_S: also take the slide down once the leading contender has had 0 wins for this many seconds.
const SEEK_QUIET_S = 0;
// SEEK_TRIGGER_WINS: wins a contender needs before the slide goes up (0 = today's 2).
const SEEK_TRIGGER_WINS = 3;
// SEEK_TRIGGER_MOVING_S (Nov 5 2026): > 0 = SEEK_TRIGGER_WINS applies only while the locked Shabad is being followed
// (the follower moved on to a pangti within this many seconds); a lock that is not moving gets the slide at today's 2
// wins. Keeps the slower slide where a right Shabad is being sung (Akhand) and drops it on stuck locks (hall mic).
// 0 = SEEK_TRIGGER_WINS applies always (as before).
const SEEK_TRIGGER_MOVING_S = 0;
// SEEK_BANI_EXEMPT: 1 = no seeking slide while the screen shows any Bani (wider than AARTI_NO_SEEK's medley Banis).
const SEEK_BANI_EXEMPT = 1;
// BANI_LEAVE_BANI (Dec 2 2026, Sravaani v2 trial; 0 = off): the Bani ID (90 = Asa Di Vaar) that the screen may leave
// for a Shabad sung inside it. While that Bani is on screen, when the text search names the same Shabad outside
// the Bani as its top result BANI_LEAVE_HITS times within BANI_LEAVE_WINDOW_S seconds, over at least
// BANI_LEAVE_SPAN_S seconds, and in at least BANI_LEAVE_SHARE of the searches in that window, each with a score
// of BANI_LEAVE_MIN or more, the screen moves to that Shabad. The Bani stays the return slot.
const BANI_LEAVE_BANI = 0;
const BANI_LEAVE_HITS = 8;
const BANI_LEAVE_SPAN_S = 15;
const BANI_LEAVE_WINDOW_S = 30;
const BANI_LEAVE_SHARE = 0.5;
const BANI_LEAVE_MIN = 0.2;
// SEEK_SPANHELD_EXEMPT: 1 = a contender the span rule is holding back does not put the slide up.
const SEEK_SPANHELD_EXEMPT = 0;
// SEEK_SPANHELD_TRIGGER (Nov 28 2026, Sravaani v2 trial, hard set): 1 = a contender that won enough decodes to switch
// but is held back by the span rule puts the seeking slide up (with SEEK_TRIGGER_WINS at SWITCH_CONFIRM the slide
// otherwise never goes up for it, and the old Shabad stays on screen). 0 = off (today).
const SEEK_SPANHELD_TRIGGER = 1;
// SEEK_CUR_FIT_S (Nov 27 2026, Sravaani v2 trial, l3clip26 / l3clip03): > 0 = the seeking slide does not go up while
// the Shabad on screen matched what was heard (PC_FRAGMENT_CUR_FIT) within this many seconds, and comes down as soon
// as the Shabad on screen matches again. 0 = off.
const SEEK_CUR_FIT_S = 10;
// AARTI_NEXT: > 0 = a contender that is one of the next AARTI_NEXT pieces in the Bani's own order switches with
// AARTI_NEXT_EASE fewer wins and without the span rule. Any other contender keeps the full bar.
const AARTI_NEXT = 0;
const AARTI_NEXT_EASE = 1;
// AARTI_EXIT_GUARD: 1 = the medley exemptions (no span rule) apply only to a contender that is itself a piece of
// Aarti or Jaap; a hop out to any other Shabad keeps the span rule.
const AARTI_EXIT_GUARD = 0;
// 6. Evidence decay (Nov 3 2026 harness rethink): each candidate Shabad keeps a running score. A judge of
// it adds (sCand - sCur - SWITCH_EVID_OFFSET) when sCand >= SWITCH_ACOUSTIC_MIN, else takes off 0.05; the
// score halves every SWITCH_EVID_HALF_S seconds; the switch commits at SWITCH_EVID_TH. Another candidate's
// decode never takes from it. Reset on every lock or switch. 0 = off (today's win counting).
const SWITCH_EVID_HALF_S = 0;
const SWITCH_EVID_TH = 0.6;
const SWITCH_EVID_OFFSET = 0.1;
// 7. Soft hold: a candidate that is not winning but still matches (>= the min) and beats the Shabad on
// screen keeps its wins instead of stepping back one. 0 = off.
const SWITCH_SOFT_HOLD = 0;
// 8. Lost-follower demotion: when the follower has not moved on for LOST_DEMOTE_S seconds, the Shabad on
// screen no longer defends itself (half the margin, every win strong) and the top-2 retrieval candidates
// are judged on every decode whatever their votes. 0 = off.
const LOST_DEMOTE_S = 0;
// 9. Text-led first lock: while searching, the full-text route's top-1 of the last TEXT_LOCK_M decodes;
// when TEXT_LOCK_K of them name the latest top-1 Shabad at score >= TEXT_LOCK_MIN, lock on it (the
// first-letter route need not nominate). 0 = off.
const TEXT_LOCK_K = 0;
const TEXT_LOCK_M = 6;
const TEXT_LOCK_MIN = 0.35;
const TEXT_LOCK_BANI = 0; // 1 = count a PAATH_POOL_BANIS Bani (Jaap) as one key across its shabads
const TEXT_LOCK_MIN_WORDS = 0; // distinct words across the K text-lock hits (0 = off)
// 9b. Plurality text lock (Nov 5 2026, sravaani-loss-diagnosis.md: AKJ saloks are the full-text top-1 in only 7-18%
// of searches at scores 0.19-0.31, yet more often than any other Shabad, while the first-letter vote never names them).
// While searching: over the last TEXT_PLURALITY_S seconds of full-text searches, the Shabad that is rank-1 most often
// locks once it has TEXT_PLURALITY_MIN_HITS rank-1 hits and leads the runner-up by TEXT_PLURALITY_LEAD hits.
// Only top-1 results scoring >= TEXT_PLURALITY_MIN count. Bani pooling as TEXT_LOCK_BANI. 0 = off (today).
const TEXT_PLURALITY_S = 0;
const TEXT_PLURALITY_MIN_HITS = 4;
const TEXT_PLURALITY_LEAD = 2;
const TEXT_PLURALITY_MIN = 0;
// TEXT_PLURALITY_AGE_S: no plurality lock in the first N seconds of a searching stretch (the early searches are noise:
// wrong locks at 4-25 s on l3clip27/36/37). A stretch restarts after a 5 s gap in searching. 0 = off.
const TEXT_PLURALITY_AGE_S = 0;
// Plurality gates (Nov 5 2026, Fork B; P4's wrong first locks aa14 / aa26 / aa27 at text scores 0.22-0.37):
// TEXT_PLURALITY_NO_POOL: 1 = no plurality lock onto a Shabad that is a piece of a pooled Bani (PAATH_POOL_BANIS: Jaap,
//   Aarti ...); those are found by the pool route. TEXT_PLURALITY_FIT: > 0 = the heard text must fit one of the
//   candidate's pangtis at least this well (maxLineScore, the switch judge's own measure) at lock time. 0 = off.
const TEXT_PLURALITY_NO_POOL = 0;
const TEXT_PLURALITY_FIT = 0;
// TEXT_PLURALITY_RATIO: > 0 = the leader's rank-1 count must be at least this multiple of the runner-up's (P4's wrong
// locks led by 1.4-1.6x; the salok it should find led by ~3.7x). 0 = off.
const TEXT_PLURALITY_RATIO = 0;
const TEXT_TAIL_WORDS = 8; // >0: the full-text route also matches the last N words of the window (best per line)
// End-of-Bani exit (switchPolicy.switchConfirmNeeded): on a sung Bani's last BANI_END_EXIT pangtis a decisive
// win commits a switch at once. 0 = off (as 9.0.4). Sung Banis only (Aarti): a recited paath decodes densely,
// so the normal confirm already follows it out, and at the end of Rehras the spoken Fateh would win at once.
const BANI_END_EXIT = 2;
const BANI_END_EXIT_BANIS = new Set([22]); // Aarti (AARTI_BANI, defined below)
// Same-Gurbani lock (ported from cycle 11): the same text stored as two shabads (Aarti in
// Sohila and in Dhanasari, a Rehras shabad and its SGGS original) searches as an exact
// tie, and a tie never locks. 1 = while searching, treat such copies as one candidate.
const DUP_AWARE_LOCK = 1;
// Pankti Cumulation (panktiCumulation.js): pangtis add up per Shabad, pauses don't reset. A
// Shabad is a set of pangtis, so each pangti heard ADDS to its Shabad's confidence instead of the
// search starting over on every pangti: different pangtis count much more than one pangti twice,
// a neighbouring pangti gets a bonus, a pangti shared by several Shabads counts about nothing, and
// alaap, held vowels, tabla and silence freeze the evidence clock instead of erasing it.
//
// Pankti Cumulation (first find): while searching, the unique full-text leader of each decode is
// the heard pangti; a Shabad locks once it holds PC_FIND.distinct different pangtis, a total of
// PC_FIND.lock and PC_FIND.lead times any other Shabad, while it is this decode's top line.
// Additive: the other search routes are unchanged. 0 = off.
const PANKTI_CUMULATION_FIND = 0;
const PC_FIND = {
  minScore: 0.35,
  minMargin: 0.05,
  marginFull: 0.15,
  repeat: 0.15,
  neighbour: 0.35,
  tauS: 90,
  lock: 1.4,
  distinct: 2,
  lead: 1.5,
  cap: 1.5,
};
const PC_QUIET_LETTERS = 8; // a decode with fewer letters heard is a pause (alaap, tabla, silence)
// 1 = first find: quiet decodes freeze the clock (always on for the switch); 0 = always fade.
const PC_FIND_FREEZE = 0;
// 1 = first find never locks a Shabad of Rehras, Sohila, Japji or Aarti: those are read as paath
// and the paath rules open the whole Bani (held-back Rehras: the first find showed its first
// Shabad early and 3 s scored wrong). 0 = off.
const PC_FIND_PAATH_SKIP = 0;
// Half pangtis (owner: ragis sing the latter half of a pangti, then its opening): also search the
// last PC_FRAG_PIECES pangti-sized pieces (>= PC_FRAG_LETTERS letters, whole words only) of the
// window on their own, so a half pangti counts for its pangti, at weight PC_FRAG.w when it scores
// >= PC_FRAG.minScore with a margin >= PC_FRAG.minMargin. 0 = off.
const PC_FIND_FRAG = 0;
const PC_FRAG_PIECES = 3;
const PC_FRAG_LETTERS = 22;
const PC_FRAG = { minScore: 0.6, minMargin: 0.1, w: 0.7 };
// Pankti Cumulation (switch): while following, the pangtis of ANOTHER Shabad add up the same way
// (pauses always freeze the clock) and the screen switches once that Shabad holds
// PC_SWITCH.distinct different pangtis, a total of PC_SWITCH.lock and PC_SWITCH.lead times any
// other Shabad (owner's live test, Oct 16: Shabad 2621 shown 77 s sooner, 0 wrong switches).
// Each heard line (>= PC_SWITCH_MIN_LETTERS letters) is searched over all Gurbani. Additive: the
// acoustic switch judge is unchanged. Never while a Bani is followed. 0 = off.
const PANKTI_CUMULATION_SWITCH = 1;
const PC_SWITCH_MIN_LETTERS = 10;
// VF_SW_CFG knobs (b-rel-fb): defaults = the release values.
const PC_SW_MIN_SCORE = 0.5;
const PC_SW_MIN_MARGIN = 0.1;
const PC_SW_MARGIN_FULL = 0.2;
const PC_SW_REPEAT = 0.15;
const PC_SW_NEIGHBOUR = 0.35;
const PC_SW_TAU_S = 90;
const PC_SW_LOCK = 2.0;
const PC_SW_DISTINCT = 3;
const PC_SW_LEAD = 2;
const PC_SW_CAP = 1.5;
const PC_SWITCH = {
  minScore: PC_SW_MIN_SCORE,
  minMargin: PC_SW_MIN_MARGIN,
  marginFull: PC_SW_MARGIN_FULL,
  repeat: PC_SW_REPEAT,
  neighbour: PC_SW_NEIGHBOUR,
  tauS: PC_SW_TAU_S,
  lock: PC_SW_LOCK,
  distinct: PC_SW_DISTINCT,
  lead: PC_SW_LEAD,
  cap: PC_SW_CAP,
};
// Repeated pangti (owner's case: "ਦਰਸ ਤੇਰੇ ਕੀ ਪਿਆਸ ਮਨਿ ਲਾਗੀ", Shabad 1512, one pangti sung again and
// again between long pauses): Pankti Cumulation (switch) also switches when ONE pangti of another
// Shabad is heard on PC_REPEAT.times separate occasions (at least PC_REPEAT.gapS apart), each
// scoring >= PC_REPEAT.minScore with a margin >= PC_REPEAT.minMargin over every other Shabad.
// 2 times showed 1512 60 s sooner on the owner's test but made 2 wrong switches; 3 made none.
// 0 = off.
const PC_SWITCH_REPEAT = 0;
const PC_REPEAT = { times: 3, gapS: 15, minScore: 0.9, minMargin: 0.15 };
// Pankti Cumulation (follower), owner's case "ਦਰਸ ਤੇਰੇ ਕੀ ਪਿਆਸ ਮਨਿ ਲਾਗੀ" (ytraji_HQk5QmYtZJA, Shabad 1512:
// pangti lag p90 7.3 s on 9.0.4). PC_FOLLOW_KEEP = 1: a pause never releases the Shabad
// follower (9.0.4 wiped its line evidence after ~3.5 s without words, 13 times on that clip, and
// then needed 4 decodes to pick a line again). PC_FOLLOW_UNIQUE = gap: a half pangti that matches
// one line clearly better than every other (by >= gap) moves the line after 1 decode, even back
// to the rahao. Shabads only (kirtan, Akhand Paath); the paath follower is untouched. 0 = off.
const PC_FOLLOW_KEEP = 0;
const PC_FOLLOW_UNIQUE = 0;
// Shared-pangti hold in the existing switch judge (owner's live test: a pangti shared by several
// Shabads flipped the screen 6 times): a switch or return WIN counts only when the heard line,
// searched over all Gurbani, puts that Shabad on top by >= PC_SHARED_HOLD_MARGIN; a shared line
// holds the count (no win, no loss). 0 = off.
const PANKTI_SHARED_HOLD = 0;
const PC_SHARED_HOLD_MARGIN = 0.05;
// Fragment confirm (fragmentConfirm.js; owner, Oct 18: "if it's any of the options it should increase
// the weight of that option"): while following, every short piece heard (>= PC_FRAGMENT.minLetters
// letters) is matched against the pangtis of each Shabad on the board (the "Changing to" card and
// the Possible new Shabads list, at most PC_FRAGMENT_CANDS of them). A piece that fits a pangti of
// a board Shabad at >= minScore (verbatim when shorter than shortLetters) and beats the Shabad on
// screen by >= minMargin adds weight to it
// (little when the pangti also fits another board Shabad; nothing when it fits the Shabad on
// screen); the panel's evidence bars show the weight rising. The "Changing to" Shabad (or one just
// nominated by the full-text search, below) confirms on 2 different pangtis, a listed one on 3.
// Pauses freeze the weights.
// Additive: the acoustic switch judge and Pankti Cumulation (switch) are unchanged. 0 = off.
const PANKTI_FRAGMENT_CONFIRM = 1;
const PC_FRAGMENT_CANDS = 6;
const PC_FRAGMENT_CACHE = 12; // candidate line profiles kept for this rule (its own cache: the judge's is untouched)
// A heard line of PC_SWITCH_MIN_LETTERS+ letters whose top Shabad over all Gurbani leads the next by
// this much nominates that Shabad as a candidate for PC_FRAGMENT_NOMINATE_S seconds, counted like the
// "Changing to" card (2 different pangtis): the board is slow to list a Shabad the judge has not
// scored yet, and the owner's case (2879) was nominated this way 3 s before its card appeared.
const PC_FRAGMENT_NOMINATE_MARGIN = 0.15;
const PC_FRAGMENT_NOMINATE_S = 30;
// Judge assist: when the switch judge's contender had a verbatim fragment hit (a pangti unique to
// it, not fitting the Shabad on screen) within the last PC_FRAGMENT_ASSIST_S seconds, one winning
// decode fewer commits the switch (owner's Oct 17 test: a correct confirm shifted the judge's
// timing so 4814 and 2727 stopped at 2 wins). 0 = off. PC_FRAGMENT_GAP_S: at most one fragment
// confirm this often.
const PC_FRAGMENT_ASSIST_S = 0;
const PC_FRAGMENT_GAP_S = 8;
// EXPERIMENT gates (GAB-Hard, Oct 18), 0 = off:
const PC_FRAGMENT_FRESH_S = 20; // a confirm counts only pangtis hit within this many seconds
const PC_FRAGMENT_RETURN = 0; // the Shabad just left confirms on 2 pangtis (like "Changing to")
// PC_FRAGMENT_NO_WAHEGURU_SHABAD (Nov 27 2026, Sravaani v2 trial, l3clip26): 1 = the fragment route does not change to a
// Shabad where at least half the pangtis are Waheguru lines (Simran inside an Akhand Kirtan Shabad is not a Shabad
// change; the judge route already holds these with SWITCH_WAHEGURU_LINE_HOLD_S). The pangti words are compared
// exactly as written.
const PC_FRAGMENT_NO_WAHEGURU_SHABAD = 0;
// PC_FRAGMENT_CUR_HOLD_S (Nov 27 2026, Sravaani v2 trial, l3clip26 / l3clip03): > 0 = the fragment route does not change
// Shabad while the Shabad on screen itself matched what was heard (score >= PC_FRAGMENT_CUR_FIT) within this many
// seconds: a real Shabad change stops matching the old Shabad, a refrain or parmaan inside it does not.
const PC_FRAGMENT_CUR_HOLD_S = 30;
const PC_FRAGMENT_CUR_FIT = 0.7;
const waheguruLineText = (uni) => {
  const ws = tokenize(uni || '');
  return ws.length > 0 && ws.filter((w) => w === 'ਵਾਹਿਗੁਰੂ').length / ws.length >= 0.5;
};
const waheguruShabad = (lines) =>
  !!lines && lines.length > 0 && lines.filter(waheguruLineText).length / lines.length >= 0.5;
const PC_FRAGMENT_COOLDOWN_S = 0; // no fragment confirm / judge assist this soon after a Shabad change
const PC_FRAGMENT_ASSIST_MIN_LETTERS = 0; // judge assist only from a hit piece this long
const PC_FRAGMENT_MIN_LETTERS_CONFIRM = 0; // the piece that completes a confirm must be this long
// A Shabad with fewer than this many real pangtis (a salok, usually sung as a parmaan inside the Shabad on
// screen) is left to the acoustic judge: fragment confirm never changes the screen to it. 0 = off.
const PC_FRAGMENT_MIN_PANGTIS = 3;
// VF_SW_CFG knobs (b-rel-fb): defaults = the release values.
const PC_FR_MIN_LETTERS = 8;
const PC_FR_MIN_SCORE = 0.8;
const PC_FR_SHORT_LETTERS = 8;
const PC_FR_SHORT_SCORE = 1.0;
const PC_FR_MIN_MARGIN = 0.25;
const PC_FR_SHARED_W = 0.2;
const PC_FR_REPEAT = 0.15;
const PC_FR_CAP = 1.5;
const PC_FR_TAU_S = 90;
const PC_FR_DISTINCT_CHANGE = 2;
const PC_FR_DISTINCT_LIST = 3;
const PC_FR_LOCK = 1.6;
const PC_FR_MIN_LINE_LETTERS = 8;
// PC_FR_SKIP_SIMRAN (Nov 5 2026): 1 = while Waheguru Simran is heard (simranHeard), fragment pieces add no weight to
// any Shabad. rn08: during Simran the fragment store confirmed a Shabad whose pangti is all Waheguru and held it 179 s.
// 0 = off (today).
const PC_FR_SKIP_SIMRAN = 1;
// PC_FR_COMMON_W (Nov 5 2026): > 0 = a fragment hit on a pangti made mostly (>= PC_FR_COMMON_SHARE of its whole words)
// of very common Gurbani words (commonWords.json: the 400 most frequent whole words in the app's Gurbani database,
// counts only) adds this weight instead of 1. Hall-mic pieces like ਮੇਰਾ / ਸਤਿਗੁਰੁ match such pangtis by chance (kh20);
// real Shabad changes ride on distinctive pangtis and keep full weight. 0 = off (today).
const PC_FR_COMMON_W = 0.2;
const PC_FR_COMMON_SHARE = 0.75;
const COMMON_WORDS = new Set(require('./commonWords').words);
// Looked up by comparing: a pangti word is read through a Compared view exactly as the database gives it (only
// dandas and numbers attached to it are skipped while comparing); no changed copy of the word is made.
const COMMON_BY_HASH = new Map();
COMMON_WORDS.forEach((w) => {
  const v = new Compared(w);
  const h = hashCompared(v);
  if (!COMMON_BY_HASH.has(h)) COMMON_BY_HASH.set(h, []);
  COMMON_BY_HASH.get(h).push(v);
});
const isCommonWord = (v) =>
  (COMMON_BY_HASH.get(hashCompared(v)) || []).some((u) => sameCompared(u, v));
const PC_FRAGMENT = {
  minLetters: PC_FR_MIN_LETTERS,
  minScore: PC_FR_MIN_SCORE,
  shortLetters: PC_FR_SHORT_LETTERS,
  shortScore: PC_FR_SHORT_SCORE,
  minMargin: PC_FR_MIN_MARGIN,
  sharedW: PC_FR_SHARED_W,
  repeat: PC_FR_REPEAT,
  cap: PC_FR_CAP,
  tauS: PC_FR_TAU_S,
  distinctChange: PC_FR_DISTINCT_CHANGE,
  distinctList: PC_FR_DISTINCT_LIST,
  lock: PC_FR_LOCK,
  minLineLetters: PC_FR_MIN_LINE_LETTERS,
  commonW: PC_FR_COMMON_W,
};
// Mool Mantar home (ported from cycle 12): the Mool Mantar begins dozens of shabads, so
// it ties exactly and never locks, leaving nothing on screen. After this many distinct
// heard fragments that tie between Japji's Mool Mantar and other shabads, show Japji's
// opening shabad (the right words); Japji Sahib itself opens only once pauri 1 is read.
const MOOL_HOME = 4;
const MOOL_HOME_MIN = 0.6;
// Returning to the shabad we JUST left is low-risk (we were confidently following
// it moments ago) and slow returns are the main cost of a brief pramaan quote or a
// mistaken switch: the true shabad kept reaching 2 wins but the shared contender
// slot was hijacked by transient candidates and reset (Level 2 clip 21: 76 s away).
// So the previous shabad keeps its own slot for a while and returns on 2 wins.
const RETURN_CONFIRM = 2;
// A sevadaar tap is folded into the judge, not bolted beside it: the shabad the
// sevadaar tapped AWAY from is vetoed as a switch candidate for a while, so the
// same false evidence that put it on screen cannot pull it straight back.
const TAP_VETO_S = 60; // the left shabad stays vetoed this long
// Bani follow: when two shabads of the same Bani are heard in recitation order
// (the second within BANI_NEXT_MAX shabads of the first), the recitation is that
// Bani, so follow the WHOLE Bani instead of shabad by shabad. One shabad alone
// never triggers it: Sodar, So Purakh and Aarti shabads are also sung as kirtan.
const BANI_NEXT_MAX = 3;
const BANI_KEY = 'bani:';
const baniIdOf = (id) =>
  typeof id === 'string' && id.startsWith(BANI_KEY) ? Number(id.slice(BANI_KEY.length)) : null;
// Paath Banis (Nitnem): a line that ONLY a paath contains opens that Bani on the
// first line heard, instead of waiting for two shabads in order. Several are
// stored as one or a few huge shabads (Chaupai 1, Tav Prasad Savaiye 2, Anand 3),
// so the two-shabad rule above could never see them. Listed in preference order:
// the 6-pauri Anand (1000) is recited far more often than the full 40 (10), so a
// pauri 1-5 or 40 line opens it and a pauri 6-39 line opens (or moves up to) 10.
// Rehras and Sohila are NOT here: their shabads are sung as kirtan too, so they keep
// the two-shabads-in-order and reading rules. Aarti IS here, opened at the user's length
// exactly as Sundar Gutka's popular list opens it, but only by lines no other paath
// has (Bhagat Dhanna ji's "Jo jan tumree bhagat karante"); a line Aarti shares with
// Sohila (Gagan mai thaal) or Rehras (the Savaiya and Dohra) never opens it.
const PAATH_BANIS = [1000, 10, 2, 4, 6, 7, 9, 22]; // Anand 6, Anand, Japji, Jaap, Savaiye x2, Chaupai, Aarti
const AARTI_SHARED_BANIS = [21, 23]; // Rehras, Sohila
const PAATH_FAMILY = {
  1000: 'anand',
  10: 'anand',
  2: 'japji',
  4: 'jaap',
  6: 'savaiye',
  7: 'savaiye',
  9: 'chaupai',
  22: 'aarti',
};
// A line also in one of these is said or sung outside a paath (Mool Mantar, Aarti
// chhands, Sohila, Ardas), so it never opens a paath on its own.
const NOT_PAATH_BANIS = [1, 23, 24]; // Gur Mantar, Sohila, Ardas (Aarti is a paath family now)
// Shabads of a paath that are also sung as kirtan in their own right.
const PAATH_SKIP_SHABADS = new Set([
  39, // Japji closing salok (Pavan Guru), also in Sohila
  7423, // Jaap Sahib chhand, also sung in Aarti
]);
// Mool Mantar and the "Aad sach ... Hai bhee sach" salok open Japji's paath but
// are recited and sung on their own (simran, before kirtan), so they never open it.
const PAATH_SKIP_VERSES = new Set([1, 2, 3, 4]);
// Rehras and Sohila shabads are sung as kirtan too, so one line never opens those
// Banis. But paath reads straight through while kirtan keeps returning to its rahao:
// this many distinct lines of the shown shabad read in order, never stepping back,
// is a paath, and a shabad that belongs to exactly one of these Banis opens it.
const PAATH_READ_LINES = 3;
// Akhand Paath (Sri Guru Granth Sahib Ji read Ang after Ang, Akhand or Sehaj Paath): a
// plain Shabad of no Bani read straight through, line after line, at a reading pace. From
// then on the paath follower carries a reading window: this Shabad and the next ones of
// Sri Guru Granth Sahib Ji (consecutive ids), listens on engine/pace's Akhand Paath schedule
// (twice as often, same model work), and crossing into the next Shabad opens it on the spot
// (no search, no judge, no new follower: the window moves on underneath).
// No button. Ends on a judge switch outside the window, on lines coming back (sung, not
// read), and on Stop. Nothing else changes: Banis, kirtan and sung Bani never enter it.
const PAATH_SEQ_LINES = 6; // distinct lines read in order before Akhand Paath following starts
const PAATH_SEQ_WPS = 1.2; // ...at this many words per second at least (kirtan sung straight through: 0.6-1.0)
const PAATH_SEQ_PACE_LINES = 2; // lines the pace is measured over at least
// A slow reader (a Gatha, Saloks read with care): this many distinct lines in order, none
// ever coming back, is a reading at any pace (kirtan returns to its rahao long before).
const PAATH_SEQ_LINES_SLOW = 12;
const PAATH_SEQ_AHEAD = 2; // Shabads ahead of the current one in the reading window
const PAATH_SEQ_CROSS = 2; // fixes inside the next Shabad before it opens (unless stepped into)...
const PAATH_SEQ_CROSS_MS = 1500; // ...spread over at least this long (one look-alike line is not a crossing)
const PAATH_SEQ_SKIP = 4; // a Shabad skipped over (not the very next one) needs more fixes...
const PAATH_SEQ_SKIP_MS = 8000; // ...over at least this long
// STTM's Banis that are whole sections of Sri Guru Granth Sahib Ji (the Bhagat Bani of each
// Raag, the Vaars; not Asa di Vaar, which is sung): two of their Shabads READ in order (the
// first at a reading pace) are Akhand Paath going through that section, so the reading
// window follows them instead of the Bani.
const AKHAND_SECTION_BANIS = new Set([
  ...Array.from({ length: 22 }, (_, i) => 55 + i), // 55-76: Raag Banis
  86,
  87,
  88,
  89,
  ...Array.from({ length: 17 }, (_, i) => 91 + i), // 91-107: Vaars
]);
const PAATH_SEQ_BACKS = 2; // moves back of 2+ pangtis that end it (kirtan returns; a reader rarely does)
// Akhand Paath following switches the projector to STTM's Akhand Paath view (see syncAkpViewRef).
const AUTO_AKHAND_VIEW = true;
// The view is a saved STTM setting: remembered here while Khalis Autopilot has it on, so a view
// left on when STTM closed (or crashed) mid Akhand Paath is put back at the next launch.
const AKP_VIEW_KEY = 'vf-akhand-view-ours';
const PAATH_SEQ_OFF = { on: false, streak: 0, backs: 0, cross: { sid: null, n: 0 }, back: null };
const PAATH_SEQ_BACK_FIXES = 4; // confident fixes in the Shabad just left...
const PAATH_SEQ_BACK_MS = 3000; // ...over at least this long: go back to it
// A move back of two pangtis or more from `prev` (the last line followed) to `line`.
const prev2Back = (prev, line) => prev != null && line < prev - 1;
// Rehras, Sohila, and Japji (whose opening shabad starts with the Mool Mantar, which
// never opens it on its own line).
const PAATH_READ_BANIS = [21, 23, 2, 22]; // + Aarti: a shabad in both Sohila and Aarti opens neither
// Jaap Sahib is stored as 22 chhand shabads of short, similar lines: while searching,
// the evidence spreads over several of them and no single chhand ever leads, so it
// never locks. Pool the votes of a paath Bani's shabads (split over at least two)
// into one candidate; a steady clear pooled lead locks its best shabad, and the
// one-line paath rule then opens the Bani.
const PAATH_POOL_JAPJI = 0;
const PAATH_POOL_JAPJI_MIN = 0.2; // Japji pools only on a strong line match (ported from b3048)
// POOL_SWAIYE (Nov 5 2026, kh17): 1 = also pool the Bhatt Swaiye (Banis 81-85, ਸਵਈਏ ਮਹਲੇ ਪਹਿਲੇ ... ਪੰਜਵੇ ਕੇ), whose
// sibling pieces share refrains, so the app finds the Swaiye as one Bani instead of hopping between siblings. 0 = off.
const POOL_SWAIYE = 0;
// SWITCH_SKIP_SIMRAN (Nov 5 2026, rn08): 1 = while Waheguru Simran is heard (simranHeard), the switch judge does not commit
// a switch (vote or backstop). rn08: with the 4 s span the judge switched onto an all-Waheguru pangti during Simran at 623 s
// and held it ~140 s; PC_FR_SKIP_SIMRAN only covers the fragment route. 0 = off.
const SWITCH_SKIP_SIMRAN = 0;
// SIMRAN_MODE (Dec 21 2026, Zipformer v1; 0 = off): 1 = one Simran check at the gate every lock passes (ngGateLock). A pangti
// that is mostly Waheguru opens no other Shabad while Waheguru was heard in the last SIMRAN_MODE_W seconds, and while Simran
// is heard no other Shabad opens unless its pangti clearly matches the latest transcript. The Shabad on screen stays.
const SIMRAN_MODE = 1;
const SIMRAN_MODE_W = 6;
// CALL_HOLD (Dec 26 2026; 0 = off): 1 = while a Jaikara or the Fateh is heard (simran.js, callNow) the screen stays on its
// pangti: no other Shabad opens and the pangti does not move, unless what is heard beside the call's own words clearly
// matches the new pangti (CALL_FIT_LINE within the Shabad on screen, CALL_FIT_SHABAD for another one), or the reading
// reaches a pangti that has the Fateh as written. A pangti the follower drifted to during the call is not shown
// after it either, until it is heard (at most CALL_DRIFT_MS). The sevadaar's own picks are never held.
const CALL_HOLD = 1;
const CALL_MIN_HEARD = 10; // characters heard beside the call before they can match a pangti
const CALL_FIT_LINE = 0.7;
const CALL_FIT_SHABAD = 0.85;
const WHOLE_PANGTI = 0.9; // as many letters heard as this much of the pangti has
const CALL_DRIFT_MS = 15000;
// SWITCH_WAHEGURU_LINE_HOLD_S (Nov 5 2026, rn08): > 0 = the switch judge does not commit onto a pangti that is itself
// mostly Waheguru (countSimran share >= 0.5) within this many seconds of Simran last being heard. rn08: the Simran slowed
// into syllables simranHeard no longer counts (595-640 s), and at 623 s the judge backstop switched onto
// ਵਾਹਿਗੁਰੂ ਵਾਹਿਗੁਰੂ ਵਾਹਿਗੁਰੂ ਵਾਹਿ ਜੀਉ and held it ~140 s. Other switches are untouched. 0 = off.
const SWITCH_WAHEGURU_LINE_HOLD_S = 60;
// FIND_PAATH_TEXT_MIN (Nov 5 2026, l3clip36/38): the full-text top-1 score the find-paath route needs before its acoustic
// rescoring (3 agreeing votes over 4+ steps, margin 0.05) may lock. Shipped finds the Akhand saloks this way at 34 s;
// Sravaani's text scores for them sit at 0.19-0.31, under the hard-coded 0.3. 0.3 = today.
const FIND_PAATH_TEXT_MIN = 0.3;
// FIND_PAATH_VOTES / FIND_PAATH_SPAN (Dec 2 2026, Sravaani v2, fresh Aarti): how many agreeing acoustic votes the
// find-paath route needs, and over how many steps they must spread, before it locks. A lock a few seconds into a
// sung Bani on little evidence held a wrong Shabad for a minute. 3 and 4 = today.
const FIND_PAATH_VOTES = 4;
const FIND_PAATH_SPAN = 12;
// STUCK_LOCK_RELEASE_S (Nov 5 2026, held-out test: wrong first locks held for minutes with the follower never moving on):
// > 0 = if the follower has not moved on through a single pangti of the locked Shabad for this many seconds since the
// lock, and a different contender is winning, release the lock: back to searching with the Waheguru slide up, instead
// of holding the wrong Shabad. 0 = off (today). General rule; N is never tuned on the test split.
const STUCK_LOCK_RELEASE_S = 0;
// STALE_HOLD_S (Nov 28 2026, Sravaani v2 trial, hard set): > 0 = while following a kirtan Shabad, if singing is heard
// for this many seconds in total with no piece of it matching the Shabad on screen (PC_FRAGMENT_CUR_FIT), let go: Waheguru slide up and back to searching. 0 = off (today).
const STALE_HOLD_S = 0;
// STALE_HOLD_ASA_S (Dec 3 2026, off by default; Asa Di Vaar development recording): > 0 = the same rule, only while
// Asa Di Vaar (Bani 90) is on screen: singing heard for this many seconds in total with no piece of it matching the
// Vaar (a Shabad sung between Pauris that has not been found yet) puts the Waheguru slide up and goes back to searching.
const STALE_HOLD_ASA_S = 12;
// STALE_HOLD_ASA_FIT (Dec 4 2026): > 0 = only heard seconds whose decode does NOT match a pangti near the Vaar cursor
// (score below this) count toward STALE_HOLD_ASA_S, so a Pauri pangti sung slowly or repeated never raises the slide.
const STALE_HOLD_ASA_FIT = 0.7;
// STALE_HOLD_ASA_RESET (Dec 4 2026): 1 = a heard decode that matches a pangti near the Vaar cursor starts the count again,
// so only an unbroken stretch of singing with no match to the Vaar raises the slide.
const STALE_HOLD_ASA_RESET = 0;
// STALE_HOLD_ASA_FIT_ALL (Dec 4 2026): 1 = the heard decode is compared against every pangti of the Vaar (not only those near
// the cursor), so the slide rises only when what is sung matches nothing in Asa Di Vaar.
const STALE_HOLD_ASA_FIT_ALL = 0;
// STALE_HOLD_ASA_VOTE (Dec 4 2026): > 0 = the slide rises only if, in the last STALE_HOLD_ASA_VOTE_WINDOW_S seconds, the text
// search named one Shabad outside the Vaar as its top result at least this many times (a Shabad really is being sung
// between Pauris). STALE_HOLD_ASA_VOTE_SKIP = a Shabad ID left out of that count (the all-Waheguru Shabad heard in Simran).
const STALE_HOLD_ASA_VOTE = 8;
const STALE_HOLD_ASA_VOTE_WINDOW_S = 30;
const STALE_HOLD_ASA_VOTE_SKIP = 5428;
// YOUNG_VOTE_S (Dec 5 2026, Sravaani v2 trial, off by default): > 0 = for this many seconds after a kirtan Shabad (not a
// Bani) comes on screen, if the text search named one other Shabad as its top result (score >= YOUNG_VOTE_MIN) at least
// YOUNG_VOTE_N times over at least YOUNG_VOTE_SPAN_S seconds inside the last YOUNG_VOTE_WINDOW_S seconds, and the Shabad
// on screen was in none of those search results, let go: Waheguru slide up and back to searching. For a first lock on
// an item that has ended while the next Shabad starts slowly (too few letters heard for the switch judge).
const YOUNG_VOTE_S = 90;
const YOUNG_VOTE_N = 6;
const YOUNG_VOTE_MIN = 0.6;
const YOUNG_VOTE_WINDOW_S = 20;
const YOUNG_VOTE_SPAN_S = 8;
const YOUNG_VOTE_SKIP = 5428; // a Shabad ID left out of the count (the all-Waheguru Shabad heard in Simran)
// SEEK_MAX_S (Nov 28 2026): > 0 = a seeking slide that has stayed up this many seconds without
// a switch or a return goes back to a fresh search instead of waiting on the old Shabad. 0 = off (today).
const SEEK_MAX_S = 120;
const PAATH_POOL_BANIS = [
  4,
  AARTI_BANI,
  ...(PAATH_POOL_JAPJI > 0 ? [2] : []),
  ...(POOL_SWAIYE > 0 ? [81, 82, 83, 84, 85] : []),
]; // Jaap Sahib; Aarti (a medley of pieces); Japji (knob)
const PAATH_POOL_STABLE = 3; // decodes the pooled lead must hold
// The same pooling on the full-text search (the first letters of Jaap's short words
// are often misheard, so the vote above can stay empty): this many of the last
// PAATH_POOL_WINDOW searches whose top line is a shabad of that Bani lock it.
const PAATH_POOL_WINDOW = 8;
const PAATH_POOL_HITS = 5;
// Aarti needs fewer: its pieces are long Savaiye whose words score low when a whole hall
// sings them, so the top line lands on an Aarti piece persistently but weakly. 4 of 8 at
// the same score floor fires on no kirtan cold start (41 Level 2 clips) that 5 of 8 did not.
// PAATH_POOL_HITS_AARTI / PAATH_POOL_NEAR (Nov 27 2026, Sravaani v2 trial): hits needed for the Aarti, and how far below
// the top full-text line a line of a pooled Bani may sit and still count as that decode's pooled hit (0 = top line only).
const PAATH_POOL_HITS_AARTI = 3;
const PAATH_POOL_NEAR = 0.1;
// SUNG_SKIP_DWELL (Nov 29 2026, Sravaani v2 trial): > 0 = on a sung Bani (Asa Di Vaar), a move past the next line must
// persist this many windows before the follower takes it (0 = the follower's own setting, 1 window).
const SUNG_SKIP_DWELL = 4;
// PAATH_POOL_WINDOW_AARTI: > 0 = the Aarti counts its hits over this many decodes (other pooled Banis keep
// PAATH_POOL_WINDOW). PAATH_POOL_NEAR applies to lines of the Aarti only (pt01: with Jaap Sahib included, a Paath clip
// locked a wrong Bani).
const PAATH_POOL_WINDOW_AARTI = 24;
// PAATH_POOL_NO_TIE: 1 = a line of the Aarti that scores the same as a line of a Shabad outside the Aarti (a pangti
// that more than one Shabad shares) does not count as an Aarti hit: a shared pangti cannot tell which Bani is being read.
// 2 = only when that other Shabad belongs to another Bani (a line the Aarti shares with Japji Sahib, say).
const PAATH_POOL_NO_TIE = 2;
const PAATH_POOL_HITS_BY_BANI = { [AARTI_BANI]: PAATH_POOL_HITS_AARTI };
const PAATH_POOL_TEXT_MIN = 0.2; // minimum full-text score of that top line
// Kirtan pace (engine/pace.js): on a slow PC the Shabad search runs less often (searchScale =
// its hop / today's hop, 1 on every PC that is not paced). The search's lock evidence is counted
// per search, so with fewer searches a Bani such as Japji never gathered enough before its
// opening passed (sim 0.48: Japji 100 -> 0). Counts and vote fading are kept per second instead:
// a count of k searches becomes k / scale, and each vote is worth scale times as much and fades
// scale times as fast. At scale 1 every rule is exactly as before.
const perSearch = (k, scale) => (scale > 1 ? Math.max(1, Math.round(k / scale)) : k);
// A leader must still hold for at least two searches in a row: one search alone never locks
// (at the 0.75 s hop, round(2 / 1.5) = 1 let single searches lock wrong Shabads; GCP 0.65 pt01).
const perSearchStable = (k, scale) =>
  scale > 1 ? Math.max(Math.min(k, 2), Math.round(k / scale)) : k;
// ...but a paced lock still needs as much audio behind it as today's: the searches it won must
// span at least today's 4 wins x 0.5 s (fewer, longer-spaced searches may not lock on ~1 s of a
// short phrase that today's schedule would have outgrown; sim 0.48 pt01).
const LOCK_WIN_SPAN_MS = 1500;
const winSpanMs = (entries, id) => {
  const t = entries.filter((e) => e.candidates[0]?.shabadId === id && e.at).map((e) => e.at);
  return t.length > 1 ? Math.max(...t) - Math.min(...t) : 0;
};
// Rehras and Aarti are followed at the extra-long length, Kirtan Sohila at the long length,
// whatever the user's own Sundar Gutka length (see baniLength.js): while one of them is open
// the Bani length is raised to it (never lowered) and restored when it ends.
// Stop never moves the screen: the length Voice-Follow raised for a Bani (Rehras, Aarti,
// Sohila) stays while that Bani is still up, because putting the user's length
// back reloads the Bani and the pane jumps to its first line (Renton, Oct 2026: a
// sevadaar pressed Stop mid-Rehras and had to scroll back down to the line). The user's
// length comes back once the screen has moved on. pending = { prev, to, baniId }.
//   'keep'    the raised Bani is still on screen at the raised length: leave it.
//   'restore' the screen shows something else now: put the user's length back.
//   'drop'    the length was changed by hand since: the user's choice stands.
const PENDING_LENGTH_KEY = 'vf-length-restore';
export const pendingLengthAction = (pending, nav) => {
  if (!pending) return 'keep';
  if (nav.baniLength && pending.to && nav.baniLength !== pending.to) return 'drop';
  const sameBani =
    nav.isSundarGutkaBani && !nav.isCeremonyBani && nav.sundarGutkaBaniId === pending.baniId;
  return sameBani ? 'keep' : 'restore';
};
const BANI_LENGTH_ALL = ['existsSGPC', 'existsMedium', 'existsTaksal', 'existsBuddhaDal'];
// Pooled search votes of one PAATH_POOL_BANIS Bani (see there), or null.
function poolPaathVotes(ranked, index) {
  let bani = null;
  let pool = 0;
  let other = 0;
  let bestSid = null;
  let bestV = 0;
  let members = 0;
  ranked.forEach(([sid, v]) => {
    const b = (index.byShabad.get(sid) || [])
      .map((x) => x.bani)
      .find((x) => PAATH_POOL_BANIS.includes(x));
    if (b != null && !PAATH_SKIP_SHABADS.has(sid) && (bani == null || b === bani)) {
      bani = b;
      pool += v;
      members += 1;
      if (v > bestV) {
        bestV = v;
        bestSid = sid;
      }
    } else if (v > other) other = v;
  });
  if (bani == null || members < 2 || pool < DETECT_MIN_EVIDENCE) return null;
  if (pool / (pool + other) < AUTO_LOCK_CONF) return null;
  return { bani, sid: bestSid };
}
// True when the full-text search (the entries the context lock tallies) recently put a
// shabad of `bani` among its leaders with a real score.
function poolTextAgrees(bani, index, memory) {
  const entries = (memory && memory.entries) || [];
  return entries.some((e) =>
    e.candidates.some(
      (c) =>
        c.score >= PAATH_POOL_TEXT_MIN &&
        (index.byShabad.get(c.shabadId) || []).some((x) => x.bani === bani),
    ),
  );
}
// The Bani in which `nextId` follows `prevId` most closely, in order; else null.
// Two Banis can hold the same pair in order (the Savaiya and Dohra close both the long
// Rehras and the Aarti): then the Bani that also holds the shabads shown just before
// wins (`prefer`: bani -> how many recent shabads it contains), and failing that Aarti,
// whose pieces are sung straight through, over Rehras, which the reading rule catches.
function findBaniSequence(index, prevId, nextId, prefer = null) {
  const a = index.byShabad.get(prevId) || [];
  const b = index.byShabad.get(nextId) || [];
  let best = null;
  let bestGap = Infinity;
  let bestPref = -1;
  const rank = (bani) => ((prefer && prefer.get(bani)) || 0) + (bani === AARTI_BANI ? 0.5 : 0);
  a.forEach((x) =>
    b.forEach((y) => {
      const gap = y.pos - x.pos;
      if (x.bani !== y.bani || gap < 1 || gap > BANI_NEXT_MAX) return;
      const pref = rank(x.bani);
      if (gap < bestGap || (gap === bestGap && pref > bestPref)) {
        best = x.bani;
        bestGap = gap;
        bestPref = pref;
      }
    }),
  );
  return best;
}
// Recently shown shabads (newest last), for the Bani preference above.
const RECENT_SHABADS = 4;
function baniPreference(index, recent) {
  const prefer = new Map();
  recent.forEach((sid) =>
    (index.byShabad.get(sid) || []).forEach((x) =>
      prefer.set(x.bani, (prefer.get(x.bani) || 0) + 1),
    ),
  );
  return prefer;
}
const CORRECTION_SECONDS = 45; // audio kept before a sevadaar correction
const RETURN_WINDOW_S = 240; // (480 decodes at the 0.5 s hop; a Shabad is now heard about once a second)
// Strong-win fast path: a win this decisive (far above the 0.60/0.20 confusion
// zone, inside the >=0.67/>=0.33 zone real switches score) counts double, so a
// clear new shabad commits in ~2 decodes (~1s) instead of ~3. Borderline matches
// still need the full 3 — the false-switch protection is untouched, only the
// unmistakable cases go faster.
const SWITCH_STRONG_MIN = 0.85; // candidate absolute score for a decisive win
const SWITCH_STRONG_MARGIN = 0.3; // ...and margin over the current shabad
// Acoustic backstop (FOLLOWING phase): sung shabads the first-letter vote never
// surfaces are the measured starvation case, so a second proposer screens the
// WHOLE shabad field by first-letter overlap (cheap) and rescores survivors by
// line text. Overlap 2 keeps the full win on real kirtan; 3+ collapses recall.
const BACKSTOP_TOP_N = 60; // survivors rescored per decode (ranked by overlap)
const BACKSTOP_MAX_LOADS = 3; // uncached line-profile loads kicked per decode
const BACKSTOP_CACHE_MAX = 300; // cap on cached line profiles (oldest evicted)
// Heard-length hold: a decode thinner than this neither wins nor steps back.
// Short fragments fully contained in an unrelated short line score ~1.0 and
// were ~3/4 of false switches on the 86-min sung stream; holding for the next
// decode (~0.5s later) costs ~nothing.
// JUDGE_SHORT_LETTERS (Dec 20 2026, round 3; 0 = off, today's behaviour): > 0 = while FOLLOWING, a decode with fewer than
// DETECT_MIN_LETTERS first letters (slow Kirtan: one to three words per decode) no longer skips the whole switch judge when
// it has at least this many first letters and SWITCH_HYP_MIN heard letters. The first-letter vote sits the decode out; the
// judge's text-search proposer (backstop), the return slot and the seeking-slide rules run as on any decode.
const JUDGE_SHORT_LETTERS = 0;
// SWITCH_SPAN_UNHEARD_S (Dec 20 2026, round 3; 0 = off, today's behaviour): > 0 = the span rule does not hold a switch back
// once this many seconds of heard singing (decodes of SWITCH_HYP_MIN letters or more) have gone by since the Shabad or Bani on
// screen last fitted what was heard (NG_FIT, or a follower move) or came on screen. A Shabad that is being sung keeps the
// span rule's protection against a quoted line; one that nobody has sung for this long has nothing to protect.
const SWITCH_SPAN_UNHEARD_S = 0;
// YOUNG_VOTE_SKIP_SIMRAN (Dec 20 2026, round 3; 0 = off): 1 = a text search made while Waheguru Simran is
// heard (simranHeard) is not added to the search-vote window of YOUNG_VOTE_S: during Simran the search names the all-Waheguru
// Shabads, which says nothing about a change of Shabad (as PC_FR_SKIP_SIMRAN for the fragment route).
const YOUNG_VOTE_SKIP_SIMRAN = 1;
// JUDGE_SHORT_UNHEARD_S (Dec 20 2026, round 3; 0 = no such condition): > 0 = JUDGE_SHORT_LETTERS applies only once this many
// seconds of heard singing have gone by with none of it fitting the Shabad or Bani on screen (counted as SWITCH_SPAN_UNHEARD_S).
const JUDGE_SHORT_UNHEARD_S = 0;
// SWITCH_UNHEARD_YOUNG_S (Dec 21 2026, round 4; 0 = off, today's behaviour): > 0 = a kirtan Shabad on screen (not a Bani)
// that nothing heard has fitted for this many seconds of heard singing (counted as SWITCH_SPAN_UNHEARD_S) is judged as a
// Shabad in its first minute is (SWITCH_YOUNG_* thresholds, no span hold). The settled thresholds protect a Shabad that
// is being sung; one that nobody has sung for this long has nothing to protect.
const SWITCH_UNHEARD_YOUNG_S = 0;
// SWITCH_UNHEARD_YOUNG_SIMRAN_S (Dec 21 2026, round 4; 0 = no such condition): > 0 = SWITCH_UNHEARD_YOUNG_S does not apply
// within this many seconds of Waheguru Simran last being heard (simranLastAt, as SWITCH_WAHEGURU_LINE_HOLD_S). In Akhand
// Kirtan the Shabad on screen goes unheard because Simran is sung between its pangtis, not because the Shabad changed:
// with the rule on during Simran the judge moved onto the all-Waheguru Shabads (Train Akhand Kirtan list: 13 of the 17
// added Shabad changes came within 30 s of Simran).
const SWITCH_UNHEARD_YOUNG_SIMRAN_S = 0;
const SWITCH_HYP_MIN = 8; // chars of heard audio needed to count a win
// Display hold: sung audio often yields a decode with no banidb hit, and in
// kirtan a single pangti can take 5-25s with natural pauses. Wiping the visible
// shortlist on empty decodes deletes what the user is watching mid-shabad, so
// the last shortlist stays up until fresh votes replace it. The backstop (~30s
// at hop 0.5) only clears a truly dead session, so a stale list can never sit
// in front of the presenter for a full minute.
const EMPTY_HOLD_DECODES = 60;
// The CURRENT shabad is scored RELATIVE TO THE FOLLOWER CURSOR, not as a global max
// over all its lines. Otherwise, starting a new shabad whose opening words happen to
// appear in some far-off line of the shabad we're on keeps the current score high
// and blocks the switch. We only credit the current shabad for matching where we
// actually are (a small band around the cursor, biased forward for normal singing).
const CUR_SCORE_BACK = 1; // lines behind the cursor still counted as "current"
const CUR_SCORE_AHEAD = 5; // lines ahead of the cursor still counted as "current"
// A Bani on screen has hundreds of lines (Rehras ~300, full Anand ~200), and some line
// of it partly matches almost any new kirtan, so judging the current text across ALL its
// lines kept the app inside the Bani long after a new shabad began. For a Bani, the
// all-lines bar only looks this far around the cursor (a shabad-sized neighbourhood).
const BANI_CUR_SPAN = 8;
// Highlight gating: don't chase the projected line onto similar-worded lines of the
// OLD shabad. Freeze entirely while a switch is being evaluated; otherwise move on
// any reasonably confident frame. (Kept modest so a freshly-switched follower, which
// starts with low confidence, isn't frozen in place — that read as "stops working".)
const UI_MOVE_CONF = 0.4;
// Volume label lines (mic loudness as rms of the raw signal, 0..1; no gain control is applied):
// below SILENT = no sound, below GOOD = low, below GREAT = good, above = great.
// The label reads the louder moments (80th percentile of 250 ms windows over the last 4 s),
// so pauses between lines don't pull it down. Set from bench recordings while singing: the
// home laptop test that followed well ~0.009 (good), Fremont laptop mic 0.03-0.19, Renton
// hall feed 0.06-0.5 (good to great).
const VOL_SILENT_RMS = 0.0005; // about -66 dBFS: nothing reaches the app (needs 8 s of it)
const VOL_GOOD_RMS = 0.004; // about -48 dBFS: below this the mic is too quiet
const VOL_GREAT_RMS = 0.1; // about -20 dBFS: a strong, clear feed
const VOL_LEVEL_WINDOWS = 16; // 4 s of 250 ms windows for low / good / great
const VOL_SILENT_WINDOWS = 32; // 8 s of silence before "No sound" (a pause is not a dead mic)
const VOL_ORDER = ['none', 'low', 'good', 'great'];
const HEARD_MIN_CONF = 0.88; // what-it-hears strip: below this the text is letters, not words
const HEARD_KEYS_KEEP = 14; // recent heard words kept for marking matches in candidate lines
// Marking heard words in a candidate line. The pangti word is read exactly as the database gives
// it (a Compared view: only dandas and numbers attached to it are skipped), every letter and
// lagan matra counted; no letter is ever exchanged. The leniency is for the heard word only: a
// lagan matra of the pangti that the heard word lacks costs half a character (the model often
// does not hear it), never nothing. The heard key is the heard word, compared as heard.
const wordKey = (w) => heardForComparing(w);
const isGurbaniMark = (cp) =>
  (cp >= 0x0a3c && cp <= 0x0a4d) ||
  cp === 0x0a51 ||
  cp === 0x0a70 ||
  cp === 0x0a71 ||
  cp === 0x0a75;
const isLetter = (cp) => (cp >= 0x0a05 && cp <= 0x0a39) || (cp >= 0x0a59 && cp <= 0x0a5e);
const wordMatches = (k, l) => {
  const v = new Compared(l);
  let letters = 0;
  for (let j = 0; j < v.length; j += 1) if (isLetter(v.code(j))) letters += 1;
  if (k.length < 2 || !letters) return false;
  const heard = Array.from(k, (ch) => ch.codePointAt(0));
  let i = 0;
  let j = 0;
  let missed = 0; // pangti marks the heard word lacks
  while (i < heard.length && j < v.length) {
    const p = v.code(j);
    if (heard[i] === p) {
      i += 1;
      j += 1;
    } else if (isGurbaniMark(p)) {
      missed += 1;
      j += 1;
    } else break;
  }
  while (j < v.length && isGurbaniMark(v.code(j))) {
    missed += 1;
    j += 1;
  }
  const agreed = i - missed / 2;
  if (i === heard.length && j === v.length) return agreed >= heard.length - 1;
  return agreed >= Math.max(4, Math.ceil(0.7 * Math.min(heard.length, letters)));
};
// A pangti's words exactly as the database gives them (split at spaces only); ॥੧॥ and the like
// stay as they are, shown and never marked.
const lineWordsOf = (line) => (line || '').split(/\s+/).filter(Boolean);
// Gurbani is shown in the app's Gurmukhi font (the .gurmukhi class), which is ASCII-encoded.
// The engine works in Unicode; a pangti is shown as the database's own text (shownPangti.js).
const toAkhar = shownText;
// Gurbani in the app's Gurmukhi font.
const Gurmukhi = ({ text }) => <span className="gurmukhi">{toAkhar(text)}</span>;
Gurmukhi.propTypes = { text: PropTypes.string };
// The transliteration chosen in Khalis Autopilot's settings, under a pangti from the database. Never used
// for the heard words (those are the model's, not Bani).
const useTranslitChoice = () =>
  resultsTranslitChoice(useStoreState((state) => state.userSettings.autopilotTransliteration));
const LineTranslit = ({ text }) => {
  const choice = useTranslitChoice();
  if (choice === 'none' || !text) return null;
  return (
    <span className={`vf2-translit is-${choice}`} lang={choice === 'hindi' ? 'hi' : 'en'}>
      {resultsTranslit(toAkhar(text), choice)}
    </span>
  );
};
LineTranslit.propTypes = { text: PropTypes.string };
// The next pangti: unchanged markup without a transliteration (the row's ellipsis rules expect it).
const NextPangti = ({ text }) => {
  if (useTranslitChoice() === 'none') return <Gurmukhi text={text} />;
  return (
    <span className="vf2-next-text">
      <Gurmukhi text={text} />
      <LineTranslit text={text} />
    </span>
  );
};
NextPangti.propTypes = { text: PropTypes.string };
// A line with the heard words in bold, so a candidate shows why it is there.
const MarkedLine = ({ line, keys }) => {
  const words = lineWordsOf(line);
  const shown = shownWords(line);
  if (!keys.length || !words.length) return <Gurmukhi text={line} />;
  return (
    <span className="gurmukhi">
      {words.map((w, i) => {
        const hit = keys.some((k) => wordMatches(k, w));
        return (
          // eslint-disable-next-line react/no-array-index-key
          <span key={i} className={hit ? 'vf2-hl' : ''}>
            {i ? ' ' : ''}
            {shown[i]}
          </span>
        );
      })}
    </span>
  );
};
MarkedLine.propTypes = { line: PropTypes.string, keys: PropTypes.arrayOf(PropTypes.string) };
MarkedLine.defaultProps = { line: '', keys: [] };
const HEARD_CLEAR_MS = 5000; // strip empties after this long without a confident word
const BOARD_LOG_MS = 1000; // session log: the candidate list at most once a second, on change
// The pangti a candidate card shows: the line it was heard on, else its first verse.
const cardLine = (b) => (b.line || (b.verse ? readPangti(b.verse) : '')).trim();
const HEARD_TENTATIVE_WORDS = 2; // the tail of a decode is still being sung: not merged until it settles
const HEARD_SHOW_WORDS = 10; // the strip shows this many settled words, newest always in view
const RATING_ASK_MS = 20000; // after Stop, the one-tap rating stays for this long
const HEARTBEAT = false; // the slow breath of the current card: off (not an agreed design)
const HEARTBEAT_MIN_SCORE = 0.5; // current-line match score that counts as a beat
const HEARTBEAT_MIN_MS = 2400; // slow pulse: one breath at most this often // follower confidence required to move the on-screen line

// Two modes carried over from the web lab: Path (spoken paatth) and Kirtan
// (sung). Both map to the karansea CTC + line decoder with the same tuned
// params (the JS engine DEFAULTS), so the label is the only difference for now.
const MODES = {
  kirtan: { label: 'Kirtan (sung)', profile: 'kirtan' },
  path: { label: 'Path (recitation)', profile: 'karansea' },
};

// The microphone chosen on the start screen (a deviceId; empty = the system default).
// Per-computer convenience, so browser storage is enough.
const MIC_PREF_KEY = 'vf-mic-device';
const { isPhoneInput } = require('./phoneInputs');
const micReminder = require('./micReminder');

const readMicPref = () => {
  try {
    return window.localStorage.getItem(MIC_PREF_KEY) || '';
  } catch (e) {
    return '';
  }
};
// Where "Open Settings" goes when the system has blocked the microphone, per platform.
const MIC_SETTINGS_URL = {
  darwin: 'x-apple.systempreferences:com.apple.preference.security?Privacy_Microphone',
  win32: 'ms-settings:privacy-microphone',
};
const MIC_DENIED_DESC = {
  darwin: 'VOICE_FOLLOW.MIC_DENIED_DESC_MAC',
  win32: 'VOICE_FOLLOW.MIC_DENIED_DESC_WIN',
};
// A capture error that means the microphone is blocked (not missing or busy).
const isMicBlocked = (e) => !!e && (e.name === 'NotAllowedError' || e.name === 'SecurityError');
const saveMicPref = (deviceId) => {
  try {
    if (deviceId) window.localStorage.setItem(MIC_PREF_KEY, deviceId);
    else window.localStorage.removeItem(MIC_PREF_KEY);
  } catch (e) {
    // Storage unavailable: the choice lasts for this run only.
  }
  window.dispatchEvent(new CustomEvent('vf-mic-chosen'));
};

// Raw Float32 PCM worklet, inlined as a Blob so there is no file:// path to
// resolve inside the packaged app. Mirrors public/voice-follow-pcm-worklet.js.
const WORKLET_SRC = `
class VoiceFollowPcm extends AudioWorkletProcessor {
  constructor() { super(); this._chunk = new Float32Array(2048); this._filled = 0; }
  process(inputs) {
    const input = inputs[0];
    if (input && input[0]) {
      const ch = input[0];
      for (let i = 0; i < ch.length; i++) {
        this._chunk[this._filled++] = ch[i];
        if (this._filled === this._chunk.length) {
          const out = this._chunk.slice(0);
          this.port.postMessage(out.buffer, [out.buffer]);
          this._filled = 0;
        }
      }
    }
    return true;
  }
}
registerProcessor('voice-follow-pcm', VoiceFollowPcm);
`;

// Sundar-gutka banis (Japji, Rehras, …) are stored with a per-length flag column;
// this maps the user's chosen baniLength to the DB column loadBani() filters on.
const BANI_LENGTH_COLS = {
  short: 'existsSGPC',
  medium: 'existsMedium',
  long: 'existsTaksal',
  extralong: 'existsBuddhaDal',
};
// Rows a Bani is FOLLOWED with. Usually the rows on screen; but the extra-long Rehras puts
// the "Sri Vaheguru ji ki fateh / Patshahi 10" header before Chaupai some 40 lines later
// (after its extra pauris) than the long list does, and Renton reads it in the long
// position, right after "Saran pare ki rakhahu sarma". Missing there, the header pulled the
// app onto Bhai Nand Lal's Ganj Nama (which opens with it). So the extra-long Rehras is
// followed with the long list's own rows merged in (each placed before the next row both
// lists share; matched in order, since header rows repeat and share ids). Those rows are
// followed and judged but never shown: the screen holds its line while they are read.
// screenLine = the row's 0-based line among on-screen rows.
async function loadFollowRows(baniId, col) {
  const rows = ((await loadBaniRows(baniId, col)) || []).filter(
    (r) => r && r.ID != null && r.Gurmukhi,
  );
  // Rows are Realm objects (fields are getters, not own properties): keep them whole.
  let merged = rows.map((row) => ({ row, off: false }));
  if (Number(baniId) === REHRAS_BANI && col === BANI_LENGTH_COLS.extralong) {
    const long = ((await loadBaniRows(baniId, BANI_LENGTH_COLS.long).catch(() => [])) || []).filter(
      (r) => r && r.ID != null && r.Gurmukhi,
    );
    // Longest common subsequence of the two lists by row id: the shared rows, in order.
    const n = rows.length;
    const m = long.length;
    const L = Array.from({ length: m + 1 }, () => new Uint16Array(n + 1));
    for (let j = m - 1; j >= 0; j -= 1) {
      for (let i = n - 1; i >= 0; i -= 1) {
        L[j][i] =
          long[j].ID === rows[i].ID ? L[j + 1][i + 1] + 1 : Math.max(L[j + 1][i], L[j][i + 1]);
      }
    }
    const before = new Map(); // index in rows -> long-only rows read just before it
    let pending = [];
    let i = 0;
    let j = 0;
    while (j < m) {
      if (i < n && long[j].ID === rows[i].ID && L[j][i] === L[j + 1][i + 1] + 1) {
        if (pending.length) before.set(i, pending);
        pending = [];
        i += 1;
        j += 1;
      } else if (i < n && L[j][i + 1] >= L[j + 1][i]) i += 1;
      else {
        pending.push({ row: long[j], off: true });
        j += 1;
      }
    }
    merged = [];
    rows.forEach((row, k) => {
      merged.push(...(before.get(k) || []), { row, off: false });
    });
    merged.push(...pending);
  }
  let k = -1;
  return merged.map(({ row, off }) => {
    if (!off) k += 1;
    return { row, offScreen: off, screenLine: Math.max(0, k) };
  });
}

// The words of a Unicode Gurmukhi line for the aligner, each exactly as written. The line is read in place
// (compared.js): spaces, dandas and numbers stand between words; nothing of the line is changed.
const isBetweenWords = (ch) => /[\s॥।\d]/.test(ch);
const tokenize = (uni) => wordsOf(uni, isBetweenWords);
// A pangti's pieces for the acoustic tokenizer, each exactly as written: the | separator and
// punctuation also stand between pieces (never inside a word).
const pangtiPieces = (line) => wordsOf(line, isIgnored);

// The DB's FirstLetterStr is keyed on ASCII-FONT first-letter char codes (e.g.
// s=115, k=107, A=65), NOT Unicode codepoints. The recognizer emits Unicode, so a
// Unicode first-letter query never matches. Build a Unicode-base -> ASCII-font
// first-letter map once from anvaad (so it always tracks the installed font), then
// convert the recognizer's transcript into the ASCII-font first-letters the search
// actually expects.
const UNI_TO_ASCII_FL = (() => {
  const m = {};
  for (let code = 33; code < 127; code += 1) {
    const c = String.fromCharCode(code);
    let base = '';
    try {
      base = anvaad.firstLetters(anvaad.unicode(c)) || '';
    } catch (_) {
      base = '';
    }
    if (base.length === 1 && !(base in m)) m[base] = c;
  }
  return m;
})();

// Unicode Gurmukhi text -> ASCII-font first-letters string (the DB search format).
const toAsciiFirstLetters = (uniText) => {
  const fl = anvaad.firstLetters(uniText || '') || '';
  return Array.from(fl, (ch) => UNI_TO_ASCII_FL[ch] || '').join('');
};

const STATUS_LABEL = {
  idle: 'Ready',
  connecting: 'Starting',
  detecting: 'Finding the Shabad',
  listening: 'Listening',
  error: 'Something went wrong',
  stopped: 'Stopped',
};

// A live percentage: eases to each new calibrated value in ~0.2 s (the value itself updates
// every decode, so the motion tracks real evidence), coloured by level.
const pctLevel = (v) => {
  if (v >= 0.8) return 'is-high';
  if (v >= 0.4) return 'is-mid';
  return 'is-low';
};
const fmtPct = (v) => `${Math.min(99.9, Math.max(0, v * 100)).toFixed(1)}%`;
// Continuous colour for a percentage: red (0) through yellow (0.5) to green (1), so the
// tint moves with the number instead of snapping between three fixed colours.
const pctHue = (v) => {
  const x = Math.min(1, Math.max(0, v));
  return x <= 0.5 ? 4 + (48 - 4) * (x / 0.5) : 48 + (135 - 48) * ((x - 0.5) / 0.5);
};
const pctColor = (v) => `hsl(${pctHue(v).toFixed(0)} 70% 42%)`;
// Each card carries its percentage as CSS variables; the card style (wash / rail / clean,
// chosen by the sevadar) decides how that shows. Colour lives in what moves, not in a box.
const pctVars = (v) => ({ '--pc': pctColor(v), '--pct': `${Math.round(v * 1000) / 10}%` });
// True while a value is still moving: drives the sheen that shows the bar is alive.
const useMoving = (value) => {
  const [moving, setMoving] = useState(false);
  const prev = useRef(value);
  useEffect(() => {
    if (Math.abs(value - prev.current) >= 0.004) {
      prev.current = value;
      setMoving(true);
      const t = setTimeout(() => setMoving(false), 1400);
      return () => clearTimeout(t);
    }
    prev.current = value;
    return undefined;
  }, [value]);
  return moving;
};
// A change rolls through the numbers in between rather than jumping: every new value is
// eased in over ~0.4 s (values arrive about every 0.5 s, so the motion stays continuous).
const ROLL_MS = 400;
const rollMs = () => ROLL_MS;
const LivePct = ({ value }) => {
  const [shown, setShown] = useState(value);
  const shownRef = useRef(value);
  useEffect(() => {
    const from = shownRef.current;
    const t0 = performance.now();
    const dur = rollMs(from, value);
    let raf = 0;
    const step = (t) => {
      const k = Math.min(1, (t - t0) / dur);
      const v = from + (value - from) * (1 - (1 - k) ** 2);
      shownRef.current = v;
      setShown(v);
      if (k < 1) raf = requestAnimationFrame(step);
    };
    raf = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf);
  }, [value]);
  return (
    <span
      className={`vf2-live-pct ${pctLevel(value)}`}
      style={{ '--pt-h': pctHue(shown).toFixed(0) }}
    >
      {fmtPct(shown)}
    </span>
  );
};
LivePct.propTypes = { value: PropTypes.number.isRequired };
const LiveBar = ({ value }) => {
  const moving = useMoving(value);
  const prev = useRef(value);
  const dur = rollMs(prev.current, value);
  useEffect(() => {
    prev.current = value;
  }, [value]);
  return (
    <div className="vf2-cand-track">
      <span
        className={`vf2-live-fill ${pctLevel(value)}${moving ? ' is-moving' : ''}`}
        style={{
          width: `${Math.round(value * 1000) / 10}%`,
          background: pctColor(value),
          transitionDuration: `${dur}ms, ${dur}ms`,
        }}
      />
    </div>
  );
};
LiveBar.propTypes = { value: PropTypes.number.isRequired };

// Shabad-level evidence on a card: one chip per distinct pangti heard from that Shabad, in the
// order they were heard (filled = heard clearly, half = heard weakly; the pangti on hover).
const EvidenceChips = ({ ev }) => {
  if (!ev || !ev.pangtis || !ev.pangtis.length) return null;
  return (
    <span className="vf2-chips" aria-label={`${ev.distinct} pangtis heard`}>
      {ev.more > 0 && <span className="vf2-chips-more">+{ev.more}</span>}
      {ev.pangtis.map((p) => (
        <span
          key={p.key}
          className={`vf2-chip ${p.clear ? 'is-clear' : ''}${!p.clear && !p.faint ? 'is-weak' : ''}${
            p.faint ? 'is-faint' : ''
          }`}
          title={p.line ? toAkhar(p.line) : ''}
        />
      ))}
    </span>
  );
};
EvidenceChips.propTypes = { ev: PropTypes.shape({}) };
// One bar per Shabad: its evidence toward a switch, with a tick at the switch line (at 80% of
// the bar, so a Shabad past the line is still seen growing). Eases to each new value.
const EV_TICK = 0.8;
const EvidenceBar = ({ fill, title }) => {
  const w = Math.min(1, Math.max(0, fill) * EV_TICK) * 100;
  return (
    <span className={`vf2-ev-bar${fill >= 1 ? ' is-over' : ''}`} title={title}>
      <span className="vf2-ev-fill" style={{ width: `${Math.round(w * 10) / 10}%` }} />
      <span className="vf2-ev-tick" style={{ left: `${EV_TICK * 100}%` }} />
    </span>
  );
};
EvidenceBar.propTypes = { fill: PropTypes.number.isRequired, title: PropTypes.string };

// Cards glide to their new places instead of jumping (FLIP): after each render, every element
// with data-flip-id that moved starts at its old place and eases to the new one in ~0.3 s.
// A Shabad leaving the list for the "Changing to" card glides up into it the same way (the
// two share the id). Positions are taken relative to the scope, so scrolling is not motion.
const FLIP_MS = 300;
const FLIP_KEEP_MS = 1500; // a card that just left is remembered this long (for its handover)
const FlipScope = ({ className, children }) => {
  const ref = useRef(null);
  const last = useRef(new Map()); // id -> { top, left, at } layout box, relative to the scope
  useLayoutEffect(() => {
    const root = ref.current;
    if (!root || typeof window === 'undefined') return;
    const still =
      window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const base = root.getBoundingClientRect();
    const now = performance.now();
    const next = new Map();
    root.querySelectorAll('[data-flip-id]').forEach((el) => {
      const id = el.getAttribute('data-flip-id');
      const r = el.getBoundingClientRect();
      // A glide still running shows as a transform: take it off to get the layout box,
      // and keep it as the place the card is seen at right now.
      let dx = 0;
      let dy = 0;
      const tf = window.getComputedStyle(el).transform;
      if (tf && tf !== 'none' && window.DOMMatrixReadOnly) {
        const m = new window.DOMMatrixReadOnly(tf);
        dx = m.m41;
        dy = m.m42;
      }
      const top = r.top - dy - base.top;
      const left = r.left - dx - base.left;
      next.set(id, { top, left, at: now });
      const prev = last.current.get(id);
      if (!prev || still) return;
      // Same place as last time: any glide still running just carries on.
      if (prev.el === el && Math.abs(prev.top - top) < 0.5 && Math.abs(prev.left - left) < 0.5)
        return;
      // Seen at: its old layout box plus whatever glide it was still in.
      const fromY = prev.top + (prev.el === el ? dy : 0) - top;
      const fromX = prev.left + (prev.el === el ? dx : 0) - left;
      if (Math.abs(fromY) < 1 && Math.abs(fromX) < 1) return;
      const anim = el;
      anim.style.transition = 'none';
      anim.style.transform = `translate(${fromX}px, ${fromY}px)`;
      // eslint-disable-next-line no-unused-expressions
      anim.offsetHeight; // apply the start position before easing away from it
      anim.style.transition = `transform ${FLIP_MS}ms cubic-bezier(0.2, 0.8, 0.2, 1)`;
      anim.style.transform = '';
    });
    root.querySelectorAll('[data-flip-id]').forEach((el) => {
      const rec = next.get(el.getAttribute('data-flip-id'));
      if (rec) rec.el = el;
    });
    last.current.forEach((rec, id) => {
      if (!next.has(id) && now - rec.at < FLIP_KEEP_MS) next.set(id, { ...rec, el: null });
    });
    last.current = next;
  });
  return (
    <div className={className} ref={ref}>
      {children}
    </div>
  );
};
FlipScope.propTypes = { className: PropTypes.string, children: PropTypes.node };

const VoiceFollow = () => {
  // Select the primitive directly rather than holding the whole navigator slice
  // object across renders — a slice reference can be an immer proxy that gets
  // revoked between selection and render.
  const activeShabadId = useStoreState((state) => state.navigator.activeShabadId);
  // Banis (Japji/Rehras/…) load via a separate content path: sundarGutkaBaniId +
  // the chosen baniLength, NOT activeShabadId. Ceremonies stay unsupported.
  const isSundarGutkaBani = useStoreState((state) => state.navigator.isSundarGutkaBani);
  const isCeremonyBani = useStoreState((state) => state.navigator.isCeremonyBani);
  const sundarGutkaBaniId = useStoreState((state) => state.navigator.sundarGutkaBaniId);
  const baniLength = useStoreState((state) => state.userSettings.baniLength);
  const navActions = useStoreActions((actions) => actions.navigator);
  // The Shabad overview (the info row in the Shabad pane) takes the slide's place. When
  // Autopilot puts a pangti up, the overview comes down, as it does on a sevadaar's click.
  const overviewShownRef = useRef(false);
  overviewShownRef.current = useStoreState((state) => !!state.navigator.shabadOverview);
  // Visible mode: the sevadaar pressed Start in the panel, so Voice-Follow drives the real
  // screen. Until then a tester build follows in the shadow (nothing on screen). In visible
  // mode each screen change is also sent to the shadow bus, so the session's system
  // timeline continues and the sevadaar's own changes can be told apart as overrides.
  const visibleRef = useRef(false);
  const shadowing = () => SHADOW_BUILD && !visibleRef.current;
  // The real screen (the sangat's) changes only while a run the sevadaar started is on: a
  // visible run (Start pressed) that is listening. A write from anything else (a hidden run,
  // a callback that lands after Stop) is dropped and logged, never shown.
  /* eslint-disable no-use-before-define */
  const screenGateLogRef = useRef(0);
  const screenOn = (what) => {
    const on =
      (!SHADOW_BUILD || visibleRef.current) && (autopilotRef.current || recognizingRef.current);
    if (on) return true;
    const t = Date.now();
    if (t - screenGateLogRef.current > 5000) {
      screenGateLogRef.current = t;
      sessionLog.logEvent('screen_blocked', {
        session: sessionIdRef.current,
        what,
        visible: visibleRef.current,
        autopilot: autopilotRef.current,
        recognizing: recognizingRef.current,
      });
    }
    return false;
  };
  /* eslint-enable no-use-before-define */
  // Anonymous usage counts for a run the sevadaar started with Start (vfAnalytics.js), and
  // what is on screen: the app's own last write vs. what the store shows, so the sevadaar's
  // own Shabad and pangti changes can be told apart from Autopilot's.
  const vfRunRef = useRef(null); // createRunStats() while a visible run lasts
  const vfScreenRef = useRef({
    appKey: null,
    appVerse: null,
    appAt: 0,
    prevKey: null,
    tapUntil: 0,
  });
  // The app wrote to the screen (mirror below): an Autopilot change, unless a card was just tapped.
  const vfAppWrote = (update) => {
    const sc = vfScreenRef.current;
    const t = Date.now();
    let key = sc.appKey;
    if (update.bani != null) key = `${BANI_KEY}${update.bani}`;
    else if (update.shabadId != null) key = String(update.shabadId);
    const verse = update.verseId != null ? update.verseId : null;
    if (key === sc.appKey && (verse == null || verse === sc.appVerse)) return; // a slide, a repeat
    const change = key !== sc.appKey ? 'shabad' : 'pangti';
    if (key !== sc.appKey) sc.prevKey = sc.appKey;
    sc.appKey = key;
    if (verse != null) sc.appVerse = verse;
    sc.appAt = t;
    const r = vfRunRef.current;
    if (r && !shadowing() && t >= sc.tapUntil) r.auto(change);
  };
  // Every line the app itself puts on screen passes through mirror(), so it is tagged here:
  // any other change of the screen line is the sevadaar's (see lineRespect.js).
  const lineRespectRef = useRef(null);
  if (!lineRespectRef.current) lineRespectRef.current = createLineRespect();
  // The last pangti stays where the Waheguru slide would be (gear menu > "Waheguru slide in pauses").
  // Everything else goes on as if the slide were up: isMiscSlideRef is true, and the same things
  // take it down. on: now; since: from when.
  const keptRef = useRef({ on: false, since: 0 });
  const [keptView, setKeptView] = useState(false);
  const setKept = (on) => {
    if (keptRef.current.on === on) return;
    keptRef.current = { on, since: Date.now() };
    sessionLog.logEvent('pangti_kept', { session: sessionIdRef.current, on }); // eslint-disable-line no-use-before-define
    try {
      setKeptView(on);
    } catch (_) {
      /* panel closing */
    }
  };
  const mirror = (update) => {
    // Autopilot writes a Shabad or a pangti: that would clear the slide too.
    if (update.verseId != null || update.shabadId != null || update.bani != null) setKept(false);
    if (update.verseId != null) lineRespectRef.current.appWrote(update.verseId, Date.now());
    try {
      vfAppWrote(update);
    } catch (_) {
      /* usage counts never get in the way of the screen */
    }
    if (SHADOW_BUILD) shadowBus.system(update);
  };
  // Stable identities (useCallback): these feed other hooks' dependency lists, and a new
  // function each render would re-run those effects (cleanup included) every render.
  const setActiveVerseId = useCallback(
    (verseId) => {
      if (shadowing()) return shadowSetVerse(verseId);
      if (!screenOn('verse')) return undefined;
      mirror({ verseId });
      if (overviewShownRef.current) navActions.setShabadOverview(null);
      return navActions.setActiveVerseId(verseId);
    },
    [navActions],
  );
  const setLineNumber = useCallback(
    (...a) => {
      if (shadowing()) return shadowNoop();
      if (!screenOn('line')) return undefined;
      return navActions.setLineNumber(...a);
    },
    [navActions],
  );
  const setMiscSlideText = useCallback(
    (...a) => (shadowing() ? shadowNoop() : navActions.setMiscSlideText(...a)),
    [navActions],
  );
  // Rehras is followed at the long length: the user's Sundar Gutka length is raised while
  // Voice-Follow shows it and restored after. In shadow mode the real setting is never
  // touched (the Bani column hidden Voice-Follow loads comes from baniLengthFor(userLength())
  // and so still raises for Rehras on its own).
  const setBaniLength = useStoreActions((actions) => actions.userSettings.setBaniLength);
  const setBaniLengthRef = useRef(null);
  setBaniLengthRef.current = (...a) => (shadowing() ? shadowNoop() : setBaniLength(...a));
  // { prev, to, baniId, real }: the user's own Bani length while Voice-Follow has raised it
  // for Rehras (real: raised on the real screen, not only in the hidden shadow run).
  const lengthOverrideRef = useRef(null);
  // A raised length left in place by Stop (see pendingLengthAction), kept across restarts.
  const pendingLengthRef = useRef(undefined);
  if (pendingLengthRef.current === undefined) {
    pendingLengthRef.current = null;
    try {
      const saved = JSON.parse(window.localStorage.getItem(PENDING_LENGTH_KEY) || 'null');
      if (saved && saved.prev) pendingLengthRef.current = saved;
    } catch (_) {
      /* No storage: the pending length lives for this run only. */
    }
  }
  const setPendingLength = (p) => {
    pendingLengthRef.current = p;
    try {
      if (p) window.localStorage.setItem(PENDING_LENGTH_KEY, JSON.stringify(p));
      else window.localStorage.removeItem(PENDING_LENGTH_KEY);
    } catch (_) {
      /* No storage. */
    }
  };
  // Opening a Bani is the same four navigator actions the Sundar Gutka screen uses; in
  // shadow mode they become one system update ("bani:<id>" at a line), nothing on screen.
  const setIsSundarGutkaBani = useCallback(
    (...a) => {
      if (shadowing()) return shadowNoop();
      if (!screenOn('setIsSundarGutkaBani')) return undefined;
      setKept(false);
      return navActions.setIsSundarGutkaBani(...a);
    },
    [navActions],
  );
  const setSundarGutkaBaniId = useCallback(
    (...a) => {
      if (shadowing()) return shadowNoop();
      if (!screenOn('setSundarGutkaBaniId')) return undefined;
      setKept(false);
      return navActions.setSundarGutkaBaniId(...a);
    },
    [navActions],
  );
  const setIsCeremonyBani = useCallback(
    (...a) => {
      if (shadowing()) return shadowNoop();
      if (!screenOn('setIsCeremonyBani')) return undefined;
      return navActions.setIsCeremonyBani(...a);
    },
    [navActions],
  );
  const setSingleDisplayActiveTab = useCallback(
    (...a) => {
      if (shadowing()) return shadowNoop();
      if (!screenOn('setSingleDisplayActiveTab')) return undefined;
      return navActions.setSingleDisplayActiveTab(...a);
    },
    [navActions],
  );
  // In shadow mode the slide Voice-Follow would put up is its own, never the sevadaar's.
  const shadowSlideRef = useRef(null);
  if (!shadowSlideRef.current) {
    shadowSlideRef.current = (visible) => {
      // eslint-disable-next-line no-use-before-define
      isMiscSlideRef.current = !!visible;
      shadowBus.system({ slide: visible ? true : null });
    };
  }
  const pauseSlide = useStoreState((state) => state.userSettings.autopilotPauseSlide);
  const pauseSlideRef = useRef(0);
  pauseSlideRef.current = pausePick(pauseSlide);
  // now: at once, whatever the setting says (Ardas, or a Shabad Autopilot has let go as not the one sung).
  const setIsMiscSlide = useCallback(
    (visible, now = false) => {
      if (shadowing()) return shadowSlideRef.current(visible);
      const wasKept = keptRef.current.on;
      const sc = vfScreenRef.current;
      const onScreen = sc.screenKey !== undefined ? sc.screenKey : sc.appKey;
      /* eslint-disable no-use-before-define */
      const slideUp = isMiscSlideRef.current && !wasKept;
      if (visible && !now && pauseSlideRef.current !== 0 && onScreen != null && !slideUp) {
        setKept(true); // (over a Shabad or Bani only: never a blank screen)
        isMiscSlideRef.current = true;
        return undefined;
      }
      setKept(false);
      if (!visible && wasKept) {
        isMiscSlideRef.current = false; // there was no slide on the screen to take down
        return undefined;
      }
      /* eslint-enable no-use-before-define */
      mirror({ slide: visible ? true : null });
      return navActions.setIsMiscSlide(visible);
    },
    [navActions],
  );
  // The pangti has stayed long enough, or the Ardas began: the slide now.
  const showKeptSlide = () => {
    if (!keptRef.current.on) return;
    if (navActions.setIsAnnouncement) navActions.setIsAnnouncement(false);
    setMiscSlideText(slideStrings.waheguru); // (never a Guru Sahib's name: that is not kept back)
    setIsMiscSlide(true, true);
  };
  // A Guru Sahib's name was up and is over, and our slide would say Waheguru now: the last pangti in
  // its place, as the setting says. false when the slide stays.
  const keepPangtiAgain = (keptBefore) => {
    const sc = vfScreenRef.current;
    const onScreen = sc.screenKey !== undefined ? sc.screenKey : sc.appKey;
    if (shadowing() || pauseSlideRef.current === 0 || onScreen == null) return false;
    // (While searching, only what was kept before the name: no Shabad that Autopilot has let go.)
    if (!keptBefore && (phaseRef.current !== 'following' || seekingRef.current)) return false; // eslint-disable-line no-use-before-define
    mirror({ slide: null });
    setKept(true); // before the slide goes: it is ours going, not the sevadaar's doing
    navActions.setIsMiscSlide(false);
    setMiscSlideText(slideStrings.waheguru);
    isMiscSlideRef.current = true; // eslint-disable-line no-use-before-define
    return true;
  };
  const isMiscSlide = useStoreState((state) => state.navigator.isMiscSlide);
  // Proper "open this shabad" action (drives viewer/projector/history/socket).
  // Kept in a ref so the async detect->lock path always calls the latest one.
  const changeActiveShabad = useNewShabad();
  const openShabadRef = useRef(changeActiveShabad);
  openShabadRef.current = (...a) => {
    if (shadowing()) return shadowOpen(a[0], a[1]);
    if (!screenOn('shabad')) return undefined;
    mirror({ shabadId: a[0], verseId: a[1] });
    return changeActiveShabad(...a);
  };
  // The navigator pane (bottom-left in Presentation) shows whatever its pane
  // attributes name; opening a Bani must update them too, exactly as the Sundar
  // Gutka screen does, or the pane keeps the old content and never highlights.
  // In shadow mode the pane is the sevadaar's: the Bani goes to the shadow bus instead.
  const updatePane = updateMultipane();
  const updatePaneRef = useRef(null);
  updatePaneRef.current = (...a) => {
    if (shadowing()) return shadowOpenBani(...a);
    if (!screenOn('bani')) return undefined;
    mirror({ bani: a[1], shabadId: null, verseId: a[2] ?? null, slide: null });
    return updatePane(...a);
  };

  const [status, setStatus] = useState('idle'); // idle|connecting|listening|detecting|error|stopped
  const [autopilot] = useState(true); // hands-free: detect + follow + auto-switch, one press
  const vetoRef = useRef(null); // { id, until }: shabad a tap just left, and when the veto ends
  const kfSwitchRef = useRef({ cur: null, session: null, store: new Map(), last: '' }); // PANKTI_CUMULATION_SWITCH
  const fragRef = useRef({
    cur: null,
    session: null,
    store: new Map(),
    top: null,
    searched: '',
    recent: new Map(),
    lastConfirm: 0,
    hitAt: new Map(),
    since: 0,
  }); // PANKTI_FRAGMENT_CONFIRM
  const fragCacheRef = useRef(new Map()); // shabadId -> profile (PANKTI_FRAGMENT_CONFIRM's own line cache)
  const baniLengthRef = useRef('short');
  baniLengthRef.current = baniLength;
  // The user's own length (what they chose), even while Rehras has it raised (by this run,
  // or by an earlier one that Stop left on screen).
  const userLength = () =>
    (lengthOverrideRef.current && lengthOverrideRef.current.prev) ||
    (pendingLengthRef.current && pendingLengthRef.current.prev) ||
    baniLengthRef.current;
  const restoreBaniLength = () => {
    const o = lengthOverrideRef.current;
    if (!o) return;
    lengthOverrideRef.current = null;
    try {
      setBaniLengthRef.current(o.prev);
    } catch (_) {
      /* Closing store. */
    }
  };
  // Stop: the raised length stays on screen (pending); only a hidden run's own bookkeeping
  // (never applied to the real setting) is simply dropped.
  const parkBaniLength = () => {
    const o = lengthOverrideRef.current;
    lengthOverrideRef.current = null;
    if (o && o.real) setPendingLength({ prev: o.prev, to: o.to, baniId: o.baniId });
  };
  // Once the screen has moved on from the Bani Stop left raised (the sevadaar opened a
  // shabad or another Bani), put the user's own length back; if they changed the length by
  // hand meanwhile, theirs stands.
  const settlePendingLength = () => {
    const action = pendingLengthAction(pendingLengthRef.current, {
      baniLength,
      isSundarGutkaBani,
      isCeremonyBani,
      sundarGutkaBaniId,
    });
    if (action === 'keep') return action;
    const { prev } = pendingLengthRef.current;
    setPendingLength(null);
    if (action === 'restore') {
      try {
        setBaniLength(prev);
      } catch (_) {
        /* Closing store. */
      }
    }
    return action;
  };
  useEffect(() => {
    settlePendingLength();
  }, [baniLength, isSundarGutkaBani, isCeremonyBani, sundarGutkaBaniId, activeShabadId]);
  const baniIndexRef = useRef(null); // { col, promise } shabad<->Bani index, built once per length
  const baniIndexReadyRef = useRef(null); // the last Bani index built (kirtan pace, see scaleFor)
  const curBaniShabadsRef = useRef(null); // Set of shabads inside the Bani being followed
  const seqReadRef = useRef({ id: null, last: -1, lines: new Set(), fired: false }); // PAATH_READ_LINES
  // Akhand Paath following (PAATH_SEQ_*): on, Shabads carried over, moves back seen, and the
  // fixes seen inside the next Shabad so far. curCursorPrevRef = the follower's previous
  // confident line inside the current Shabad; seqNextRef = the reading window of the next
  // position, built in the background after a crossing ({ sid, profile, follower }).
  const paathSeqRef = useRef({ ...PAATH_SEQ_OFF });
  const curCursorPrevRef = useRef(null);
  const seqNextRef = useRef(null);
  // Akhand Paath detection per plain Shabad (see seqDetectRef), and the Shabad before it.
  const seqPaceRef = useRef({ id: null });
  // Was Shabad `sid` (just followed) read in order at a measured reading pace (at least
  // PAATH_SEQ_PACE_LINES pangtis, nothing coming back)? (seqPaceRef record)
  const readAtPaceRef = useRef(null);
  readAtPaceRef.current = (sid) => {
    const cur = seqPaceRef.current;
    let sq = null;
    if (cur && cur.id === sid) sq = cur;
    else if (cur && cur.prev && cur.prev.id === sid) sq = cur.prev;
    if (!sq || sq.sung || !sq.seen || !sq.seen.length) return false;
    // Too little heard to tell a reading from a Shabad being sung: not a reading.
    if (sq.seen.length < PAATH_SEQ_PACE_LINES) return false;
    const span = (sq.seen[sq.seen.length - 1].t - sq.seen[0].t) / 1000;
    const words = sq.seen.slice(0, -1).reduce((m, x) => m + x.words, 0);
    return span > 0 && words / span >= PAATH_SEQ_WPS;
  };
  const recentShabadsRef = useRef([]); // last RECENT_SHABADS plain shabads shown (see baniPreference)
  const leftAtRef = useRef(new Map()); // when each of them left the screen (two-shabads-in-order rule)
  const autopilotLockRef = useRef(null);
  // Settings > Other Options > "Help Improve Voice-Follow" (on by default): keep the
  // audio before a sevadaar correction, on this computer only.
  const saveAudio = useStoreState((state) => state.userSettings.improveVoiceFollow) !== false;
  const saveAudioRef = useRef(true);
  saveAudioRef.current = saveAudio;
  // Settings > Other Options > "Record audio to improve Khalis Autopilot" (off unless turned on):
  // once the sevadaar has also agreed to the notice (RecordingConsent.jsx), what Autopilot hears
  // is saved while it runs, and the workspace bar shows the Recording sign.
  const recordAudio =
    useStoreState(
      (state) =>
        state.userSettings.autopilotRecording === true && state.app.autopilotRecordingAgreed,
    ) === true;
  const recordAudioRef = useRef(false);
  recordAudioRef.current = recordAudio;
  const setRecordingLive = useStoreActions((actions) => actions.app.setAutopilotRecordingLive);
  const recordingLiveRef = useRef(false);
  const noteRecording = useCallback(
    (on) => {
      if (recordingLiveRef.current === on) return;
      recordingLiveRef.current = on;
      setRecordingLive(on);
    },
    [setRecordingLive],
  );
  // Gear menu > "Early Verse Change" (starts at the default in user-settings.json): the Paath
  // follower reads it on every window, so a change applies to the Paath being read.
  const paathEarly = useStoreState((state) => state.userSettings.autopilotPaathEarly);
  useEffect(() => {
    engine.setPaathEarly(paathEarly);
  }, [paathEarly]);
  const paathVoiceRef = useRef(createPaathVoice()); // is Paath read or sung as kirtan?
  const ringRef = useRef(null); // rolling audio for corrections
  const sessionIdRef = useRef(null);
  // Akhand Paath view (AUTO_AKHAND_VIEW): while Khalis Autopilot drives the screen through an
  // Akhand Paath (after the reading first crossed into a next Shabad), the projector shows
  // STTM's own Akhand Paath view: the whole Shabad, the current pangti highlighted, so the
  // sangat reads on and a change a moment late does not matter. Put back when it ends. Never
  // while the sevadaar drives; a view the sevadaar turned on or off themselves is left alone.
  const akhandpatt = useStoreState((state) => state.userSettings.akhandpatt);
  const setAkhandpatt = useStoreActions((actions) => actions.userSettings.setAkhandpatt);
  const akpViewRef = useRef({ on: false }); // true = Khalis Autopilot turned the view on
  const akpStoreRef = useRef(null);
  akpStoreRef.current = { akhandpatt, setAkhandpatt };
  const syncAkpViewRef = useRef(null);
  syncAkpViewRef.current = (want) => {
    if (!AUTO_AKHAND_VIEW) return;
    const { akhandpatt: cur, setAkhandpatt: set } = akpStoreRef.current;
    if (typeof set !== 'function') return;
    if (want && !akpViewRef.current.on) {
      if (cur) return; // already on (the sevadaar's own choice): not ours to change
      akpViewRef.current.on = true;
      try {
        window.localStorage.setItem(AKP_VIEW_KEY, '1');
      } catch (_) {
        /* No storage: put back at Stop only. */
      }
      set(true);
      sessionLog.logEvent('akhand_view', { session: sessionIdRef.current, on: true });
    } else if (!want && akpViewRef.current.on) {
      akpViewRef.current.on = false;
      try {
        window.localStorage.removeItem(AKP_VIEW_KEY);
      } catch (_) {
        /* No storage. */
      }
      if (cur) set(false);
      sessionLog.logEvent('akhand_view', { session: sessionIdRef.current, on: false });
    }
  };
  // At launch: a view Khalis Autopilot left on (STTM closed mid Akhand Paath) goes back off.
  useEffect(() => {
    try {
      if (window.localStorage.getItem(AKP_VIEW_KEY) !== '1') return;
      window.localStorage.removeItem(AKP_VIEW_KEY);
    } catch (_) {
      return;
    }
    const { akhandpatt: cur, setAkhandpatt: set } = akpStoreRef.current;
    if (cur && typeof set === 'function') set(false);
  }, []);
  const sessionStartRef = useRef(0);
  const lastAutoDecisionRef = useRef(0);
  // Anonymous usage events (vfAnalytics.js) for a run the sevadaar started with Start (never
  // the hidden run): start, first Shabad/Bani on screen, stop, a summary (and a heartbeat
  // every 15 min). STTM's "Collect statistics" setting turns them off.
  const collectStatistics = useStoreState((state) => state.userSettings.statistics);
  vfAnalytics.setAllowed(collectStatistics);
  const vfPressesRef = useRef(0); // Start/Stop presses since launch
  const vfRunReady = () => {
    const r = vfRunRef.current;
    if (!r || r.state.started) return;
    r.state.started = true;
    vfAnalytics.track('vf_autopilot_start', {
      label: r.state.how,
      value: Date.now() - r.state.at,
    });
  };
  const vfRunLock = (id, kind) => {
    const r = vfRunRef.current;
    if (!r || id == null) return;
    const isBani = String(id).startsWith(BANI_KEY);
    if (kind === 'override') r.tap(); // a tapped card (the sevadaar's choice)
    const first = r.lock(id, kind, isBani);
    if (first != null) {
      vfAnalytics.track('vf_first_lock', {
        label: `${r.state.how};kind=${isBani ? 'bani' : 'shabad'}`,
        value: first,
      });
    }
  };
  // reason: user (Stop), window_close, error, other.
  const vfRunEnd = (reason = 'other') => {
    const r = vfRunRef.current;
    if (!r) return;
    vfRunRef.current = null;
    const mins = r.minutes();
    vfAnalytics.track('vf_autopilot_stop', {
      label: ['user', 'window_close', 'error'].includes(reason) ? reason : 'other',
      value: mins,
    });
    if (!r.state.started) {
      vfAnalytics.track('vf_autopilot_start', { label: `${r.state.how};ready=none` });
    }
    if (r.state.lockAt == null) {
      vfAnalytics.track('vf_first_lock', {
        label: 'none',
        value: Math.round((Date.now() - r.state.at) / 100) / 10,
      });
    }
    vfAnalytics.track('vf_session_summary', { label: r.label(vfPressesRef.current), value: mins });
  };
  const vfRunBegin = (how) => {
    vfRunEnd(); // a run that ended in an error and was never stopped
    vfRunRef.current = createRunStats({ how });
  };
  const vfRunEndRef = useRef(vfRunEnd);
  vfRunEndRef.current = vfRunEnd;
  // Window close (or reload) mid-run still sends the summary.
  useEffect(() => {
    const onUnload = () => vfRunEndRef.current('window_close');
    window.addEventListener('beforeunload', onUnload);
    return () => {
      window.removeEventListener('beforeunload', onUnload);
      vfRunEndRef.current('other');
    };
  }, []);
  // A run that ends in an error (no microphone, no model) ends here, not at the next Start.
  useEffect(() => {
    if (status === 'error') vfRunEndRef.current('error');
  }, [status]);
  // Error kinds once per app run, hidden run or not (a computer where Autopilot cannot run).
  const vfError = (kind) => vfAnalytics.error(kind, shadowing() ? 'hidden' : 'visible');
  // Why the speech model could not be started (not downloaded, damaged). Shown on the
  // panel when the sevadaar pressed Start; a hidden run never shows it.
  const [modelProblem, setModelProblem] = useState('');
  const noteModelProblem = (e) => {
    if (!shadowing()) setModelProblem(String((e && e.message) || e));
  };
  const [autoDetect] = useState(false); // blind: identify the shabad from audio, then follow (one-shot)
  // Acoustic text stays inside matching; only canonical BaniDB text is rendered.
  const [, setCands] = useState([]); // [{shabadId, verseId, verse, display, share}] shortlist
  const [, setAudioView] = useState({ seconds: 0, level: 0, rms: 0, peak: 0, device: '' });
  const volumeRef = useRef({ hist: [], state: 'good' }); // the last ~2 s of mic levels for the volume label
  const audioViewRef = useRef({ samples: 0, published: 0 });
  const [currentView, setCurrentView] = useState(null);
  const [, setRankedView] = useState([]);
  const rankedViewRef = useRef(0);
  // Presentation snapshots never feed the matching or projection policy.
  const publishRanks = useCallback((rows) => {
    const now = Date.now();
    if (now - rankedViewRef.current < 2000) return;
    rankedViewRef.current = now;
    setRankedView(rows.filter((row) => row.display).slice(0, 3));
  }, []);

  const [mode] = useState('kirtan');
  const [detail, setDetail] = useState('');
  const [pos, setPos] = useState(null); // { lineIndex, wordIndex, confidence }
  const modelDownload = useModelDownload(); // the speech model is on its way (first Start)
  // The search pane's Autopilot tab hands us a node to render the live view into; the
  // session itself keeps running here whichever tab is showing.
  const autopilotSlot = useAutopilotSlot();
  // The Autopilot tab is on screen: the sevadaar may press Start soon, so warm the model now
  // (a no-op once it is loaded; the index build at launch usually got here first).
  useEffect(() => {
    if (autopilotSlot) warmModel(0);
  }, [autopilotSlot]);
  const setAutopilotLive = useStoreActions((actions) => actions.app.setAutopilotLive);
  const setAutopilotEnabled = useStoreActions((actions) => actions.app.setAutopilotEnabled);
  // "Still following along?": '' | 'ask' | 'unanswered' | 'urgent' | 'fix' (the tab's dot shows it too).
  const presenceView = useStoreState((state) => state.app.autopilotPresence);
  const setPresenceView = useStoreActions((actions) => actions.app.setAutopilotPresence);

  const followerRef = useRef(null); // Follower (track a known shabad/bani)
  const recognizerRef = useRef(null); // Recognizer (blind auto-detect)
  const finderRef = useRef(null); // ShabadFinder (the Shabad found from the sound itself)
  const chainRef = useRef(Promise.resolve()); // serialize async inference per chunk
  // Audio captured but not yet handed to the engines (see AUDIO_BACKLOG_S).
  const backlogRef = useRef({ chunks: [], samples: 0, seconds: 0, peak: 0, merges: 0, notedAt: 0 });
  const paceOffRef = useRef(null); // unsubscribes this session's tier-step listener
  const sessionRef = useRef(0); // invalidates asynchronous work after cleanup/restart
  const transcriptSeqRef = useRef(0);
  const transcriptAbortRef = useRef(null);
  // Autopilot: one continuous session that detects, follows, and auto-switches
  // shabads hands-free. phaseRef gates which engine each audio chunk feeds.
  const autopilotRef = useRef(false);
  const phaseRef = useRef('searching'); // 'searching' (detect) | 'following' (track)
  const lockingRef = useRef(false); // a lock/switch is mid-commit — don't double-fire
  const sampleRateRef = useRef(null); // mic sample rate, for building engine sessions
  const currentShabadIdRef = useRef(null); // shabad currently projected (avoid re-open)
  // The current shabad's pangtis (acoustic scoring) and each pangti's words (order-free defense), as
  // Compared views: the text exactly as BaniDB gives it, read in place.
  const curLinesComparedRef = useRef([]);
  const curWordsComparedRef = useRef([]);
  const curProfileRef = useRef(null); // full profile of the current shabad (kept for a fast return)
  const prevShabadRef = useRef(null); // { id, profile, leftAt } — shabad we just switched away from
  const returnSlotRef = useRef(null); // { shabadId, wins, index, lastScore } — in-flight return evaluation
  const curCursorRef = useRef(null); // follower's current line index within the current shabad
  const [switchView, setSwitchView] = useState(null); // { cand, sCand, sCur, wins } for the following-phase UI
  // Live board: calibrated % for the current Shabad and every Shabad in contention, updated
  // every decode (see liveBoard.js); and a rolling transcript of what the model hears.
  const boardRef = useRef(null);
  if (!boardRef.current) boardRef.current = createBoard();
  const [board, setBoard] = useState([]);
  const boardAtRef = useRef(0);
  // Possible new Shabads as listed (candidateShelf.js): cards stay long enough to be read
  // and tapped, keep their places, and fade before they go. Display only.
  const shelfRef = useRef(null);
  if (!shelfRef.current) shelfRef.current = createShelf();
  const [shelf, setShelf] = useState([]);
  // The Shabad being checked as a change, held by the shelf a moment past the judge's wobbles.
  const [changeCard, setChangeCard] = useState(null);
  const heardLastRef = useRef(0); // when a word was last heard confidently (ms)
  const liveLeadRef = useRef(null); // the Shabad the judge is checking as a change (its id)
  const liveLeadItemRef = useRef(null); // ... and its judge entry (line, score, wins)
  const boardLogRef = useRef({ at: 0, sig: '' });
  const resetShelf = useCallback(() => {
    shelfRef.current.reset();
    liveLeadRef.current = null;
    liveLeadItemRef.current = null;
    setShelf([]);
    setChangeCard(null);
    setNameListed(null); // eslint-disable-line no-use-before-define
  }, []);
  const publishBoard = useCallback((force = false) => {
    const now = Date.now();
    if (!force && now - boardAtRef.current < 180) return;
    boardAtRef.current = now;
    const snap = boardRef.current.snapshot();
    setBoard(snap);
    const cur = phaseRef.current === 'following' ? currentShabadIdRef.current : null;
    const bani = curBaniShabadsRef.current;
    // Listed: any Shabad in contention other than the one on screen (under any id) or a
    // member of the Bani on screen; while following, never the judge's scratch work under
    // 1%; and only with a pangti to show (never an empty row). The Shabad being checked as
    // a change goes to its own card (the shelf holds it there through brief wobbles).
    const hide = [cur].filter((x) => x != null);
    const leadItem = cur != null ? liveLeadItemRef.current : null;
    let lead = null;
    if (leadItem && leadItem.shabadId !== cur) {
      const onBoard = snap.find((x) => x.shabadId === leadItem.shabadId);
      lead = {
        ...leadItem,
        line: leadItem.line || (onBoard && cardLine(onBoard)) || '',
        pct: onBoard ? onBoard.pct : leadItem.score || 0,
        prog: switchProgress(leadItem),
        ev: boardRef.current.evidenceOf(leadItem.shabadId, now),
      };
    }
    // While following, the list is the Shabad-level evidence (shabadEvidence.js): every Shabad
    // with pangtis heard, named by its strongest pangti, for as long as its evidence lasts.
    // While searching, the lock progress as before.
    const pctOf = (id) => {
      const b = snap.find((x) => x.shabadId === id);
      return b ? b.pct : 0;
    };
    const items =
      cur != null
        ? boardRef.current
            .evidenceSnapshot(now)
            .filter((e) => e.shabadId !== cur && !(bani && bani.has(e.shabadId)))
            .map((e) => {
              const best = e.ev.pangtis.reduce((m, x) => (!m || x.w > m.w ? x : m), null);
              return {
                ...e,
                line: (best && best.line) || cardLine(e),
                pct: pctOf(e.shabadId),
                prog: Math.max(e.ev.fill, 0),
                at: now,
              };
            })
            .filter((e) => !!e.line)
        : snap.filter((b) => b.role !== 'current' && !!cardLine(b));
    const listed = shelfRef.current.update({
      now,
      items,
      current: cur,
      heardAt: heardLastRef.current,
      hide,
      lead,
    });
    setShelf(listed);
    const held = shelfRef.current.changeCard(now);
    if (held) {
      // The change card's rail: the further of the evidence and the judge's own count.
      held.ev = boardRef.current.evidenceOf(held.shabadId, now) || held.ev || null;
      const judge = lead && held.shabadId === lead.shabadId ? lead.prog : held.prog || 0;
      held.prog = Math.max(judge, held.ev ? Math.min(1, held.ev.fill) : 0);
    }
    setChangeCard(held);
    // Session log (shadow sessions): the cards as listed, about once a second and only when
    // they changed, so how long a candidate stayed readable can be measured.
    if (SHADOW_BUILD && shadowBus.active() && now - boardLogRef.current.at >= BOARD_LOG_MS) {
      const r2 = (x) => Math.round(x * 100) / 100;
      const curCard = snap.find((b) => b.role === 'current');
      const cards = [
        ...(curCard
          ? [{ id: curCard.shabadId, pct: r2(curCard.pct), role: 'current', vis: 1 }]
          : []),
        ...(held ? [{ id: held.shabadId, role: 'change', vis: 1 }] : []),
        ...listed.map((c, i) => ({
          id: c.shabadId,
          pct: r2(c.pct),
          role: 'candidate',
          vis: visibleRef.current ? 1 : 0,
          pos: i,
          ...(c.fading ? { fading: 1 } : {}),
        })),
        ...shelfRef.current
          .waiting()
          .map((w) => ({ id: w.shabadId, pct: r2(w.pct), role: 'candidate', vis: 0 })),
      ];
      const sig = JSON.stringify(cards);
      if (sig !== boardLogRef.current.sig) {
        boardLogRef.current = { at: now, sig };
        shadowBus.note({ type: 'board', cards });
      }
    }
  }, []);
  const heardRef = useRef('');
  const [heard, setHeard] = useState('');
  const heardAtRef = useRef(0);
  // The strip shows words, not noise: between lines the recognizer still emits lone letters
  // from tabla, harmonium and room sound at low confidence (sung lines score ~0.93-0.99),
  // so a hypothesis has to be confident and contain at least one real word to be shown,
  // and the strip clears after a few seconds without one.
  const heardClearRef = useRef(0);
  // Heartbeat: the current card breathes once, slowly, on a decode that matched it well,
  // at most every HEARTBEAT_MIN_MS so it reads as a pulse rather than a flicker.
  const [beat, setBeat] = useState(0);
  const beatAtRef = useRef(0);
  const noteBeat = useCallback((score) => {
    const now = Date.now();
    if (!HEARTBEAT || score < HEARTBEAT_MIN_SCORE || now - beatAtRef.current < HEARTBEAT_MIN_MS)
      return;
    beatAtRef.current = now;
    setBeat(now);
  }, []);
  // Each decode covers the last few seconds of audio, so its final word or two is usually
  // cut mid-word and gets re-spelt on the next decode. Those are shown lighter as "still
  // hearing"; only words that were fully sung join the settled text.
  const tentativeRef = useRef('');
  const heardBoxRef = useRef(null); // the hearing strip: scrolled to its end when it overflows
  const [askRating, setAskRating] = useState(false); // one-tap rating offered after Stop
  const [, setVisTick] = useState(0); // re-render when Start adopts the hidden run
  const ratingTimerRef = useRef(null);
  const heardKeysRef = useRef([]); // recent heard words (keys) for marking candidate lines
  const [heardKeys, setHeardKeys] = useState([]);
  useEffect(() => {
    const el = heardBoxRef.current;
    if (!el) return;
    const over = el.scrollWidth > el.clientWidth + 1;
    el.scrollLeft = over ? el.scrollWidth : 0;
    el.classList.toggle('is-overflowing', over);
  }, [heard]);
  const noteHeard = useCallback((text, confidence = 1) => {
    const all = (text || '').split(/\s+/).filter(Boolean);
    const words = all.filter((w) => w.length >= 3);
    if (confidence < HEARD_MIN_CONF || !words.length) return;
    {
      const keys = [...heardKeysRef.current];
      all.map(wordKey).forEach((k) => {
        if (k.length >= 2 && !keys.includes(k)) keys.push(k);
      });
      heardKeysRef.current = keys.slice(-HEARD_KEYS_KEEP);
      setHeardKeys(heardKeysRef.current);
    }
    const settled = all.slice(0, -HEARD_TENTATIVE_WORDS).join(' ');
    tentativeRef.current = all.slice(-HEARD_TENTATIVE_WORDS).join(' ');
    if (settled) heardRef.current = mergeTranscript(heardRef.current, settled);
    const now = Date.now();
    if (now - heardAtRef.current >= 200) {
      heardAtRef.current = now;
      setHeard(`${heardRef.current}\u0001${tentativeRef.current}`);
    }
    heardLastRef.current = now;
    clearTimeout(heardClearRef.current);
    heardClearRef.current = setTimeout(() => {
      heardRef.current = '';
      tentativeRef.current = '';
      heardKeysRef.current = [];
      setHeard('');
      setHeardKeys([]);
    }, HEARD_CLEAR_MS);
  }, []);
  const [lineExpanded, setLineExpanded] = useState(true); // full pangti (wrapped) vs one line
  const [, setNextView] = useState(null);
  const nextViewRef = useRef(0);
  useEffect(() => {
    if (!switchView) {
      setNextView(null);
      return;
    }
    const now = Date.now();
    if (now - nextViewRef.current >= 2000) {
      nextViewRef.current = now;
      setNextView(switchView);
    }
  }, [switchView]);
  // Acoustic switch candidate being evaluated while following:
  // { shabadId, verseId, verse, linesCompared, wins, loading }
  const switchCandRef = useRef(null);
  // Acoustic backstop contender (same shape + display/lastScore/committed):
  // the best line-text match across the screened shabad field.
  const backstopRef = useRef(null);
  // Read-only canonical retrieval service, isolated from the renderer process (warmIndex).
  const runStartedAtRef = useRef(Date.now()); // when the current run began (retry gate)
  const startInFlightRef = useRef(null); // the Start being set up right now, if any
  const lineCacheRef = useRef(new Map()); // shabadId -> { linesCompared, verses } | null (loading)
  const bsWinsRef = useRef(new Map()); // backstop wins banked per shabadId (survives screen flap)
  const lockRouteRef = useRef('other'); // bench trace: which route asked for the lock
  const winHistRef = useRef(new Map()); // SWITCH_WIN_WINDOW: win timestamps per candidate shabadId
  const evidRef = useRef(new Map()); // SWITCH_EVID_HALF_S: { score, t } per candidate shabadId
  const spanRef = useRef(new Map()); // SWITCH_SPAN_S: winning { t, line } per candidate shabadId
  const baniLeaveRef = useRef({ bani: null, win: [], fire: null }); // BANI_LEAVE_BANI: top search results while the Bani is on screen
  const curSinceRef = useRef(0); // SWITCH_YOUNG_S: when the current Shabad came on screen
  const spanBaniAtRef = useRef(0); // SWITCH_SPAN_BANI: last time a Bani was on screen
  const spanAsaAtRef = useRef(0); // SWITCH_SPAN_ASA: last time Asa Di Vaar was on screen
  const pluralityAgeRef = useRef({ start: 0, last: 0 }); // TEXT_PLURALITY_AGE_S: when this searching stretch began
  const textPluralityRef = useRef([]); // TEXT_PLURALITY_S: recent full-text top-1 { t, key, shabadId, verseId }
  const textLockRef = useRef([]); // TEXT_LOCK_K: last TEXT_LOCK_M text-route top-1 { shabadId, verseId, score }
  const fragmentOk = () => true; // b-rel has no LOCK_GUARD_CHARS
  const sameGurbaniRef = useRef(new Map()); // 'a:b' -> Promise<boolean> (DUP_AWARE_LOCK)
  const bsAdoptKeyRef = useRef(''); // last screened field we ran adoption against
  // Seeking slide: while a switch evaluation is genuinely live (a contender is
  // beating the current shabad), the projector shows the Waheguru slide instead
  // of a possibly-wrong shabad. seekingRef tracks whether WE put it up, so we
  // never clear a misc slide the user opened themselves.
  const seekingRef = useRef(false);
  const asaStallRef = useRef({ session: null, cursor: null, heardS: 0 }); // STALE_HOLD_ASA_S
  const youngVoteRef = useRef({ cur: null, win: [] }); // YOUNG_VOTE_S: recent text-search tops while a young Shabad is on screen
  const asaVoteRef = useRef([]); // STALE_HOLD_ASA_VOTE: recent top text-search results while the Vaar is on screen
  const seekQuietRef = useRef(0); // SEEK_QUIET_S: when the leading contender last fell to 0 wins under the slide
  // Not-Gurbani slide (NG_*): ours = we put the Waheguru slide up for non-Gurbani audio;
  // lastFit = when Gurbani last fitted; hops = the last NG_TALK_MS of decodes ({t, s, fit,
  // word}); lastProgress = the follower's last move on; back = fitting decodes in a row while
  // our slide is up;
  // gurbaniLevel = how loud Gurbani has been this session (the bar for "quiet").
  const ngFresh = () => ({
    ours: false,
    ret: [],
    texts: [],
    talkSince: null,
    probation: null,
    session: null,
    lastFit: 0,
    lastOwn: 0, // when more of a pangti on screen than a Guru Sahib's name was last heard
    nameSaidAt: 0, // the name on the slide was last said as more than in passing
    nameAlone: false, // the name's slide is up over a Shabad that has the name (ngNameAlone)
    keptUnder: false, // a pangti was kept (keptRef) when the name's slide went up
    lastSung: 0, // as lastFit, without the transcripts that are mostly Waheguru (ngSimranWait)
    hops: [],
    lastProgress: 0,
    lastFollow: 0,
    lastMove: 0, // the follower's last move on, at any confidence (read-Bani tier clock)
    followLine: null,
    followWord: -1,
    back: 0,
    gurbaniLevel: 0,
    levels: [],
    katha: null, // someone is speaking (spoken.js): { moves, found }, found: a pangti said in it was shown
    chosen: null, // what the sevadaar chose while someone speaks: { moves }, until it is read on
    chosenAt: 0, // the sevadaar picked this Shabad, or moved to another pangti of it
    spokenSkip: false, // the sevadaar took that slide down, or picked a Shabad: not again for this katha
    progress: [],
    sm: [],
    smBuf: [],
    smSamples: 0,
    smBusy: false,
    hold: null, // { kind: 'ardas' | 'talk' | 'english' | 'quiet', since }
    simran: createSimran(), // Waheguru Simran heard (simran.js)
    names: createGuruNames(), // Guru Sahibaan's names heard (guruNames.js)
    guru: null, // our slide has this Guru Sahib's name (its place in dhanguruStrings), not Waheguru
    listed: null, // the name in the panel's list
    guruOver: false, // ...and the Waheguru slide was up before it: it comes back after
    guruSkip: false, // the sevadaar took that slide down, or picked a Shabad: not again for these names
    loud: [], // { t, s }: audio chunks above the quiet bar in the last NG_QUIET_MS
    floor: [], // a quiet chunk (25th percentile) of every NG_FLOOR_BUCKET_MS in the last NG_FLOOR_MS
    floorNow: null, // { t, v: [] }: the chunk levels of the bucket being filled
    strongSeen: null, // { [shabadId]: t }: strong matches seen while talking or held
    ardasOn: 0, // when an Ardas hold was last on
    ardasAt: 0, // when the Ardas going on (or last heard) was recognised
    heldLines: null, // { [shabadId]: { [verseId]: t } }: pangtis found while an Ardas hold is on
    holdLogAt: 0,
  });
  const ngRef = useRef(ngFresh());
  const ngEnterSearchingRef = useRef(null); // enterSearching, defined further down
  // What the panel says while the hold is on (null: nothing held).
  const [ngHoldView, setNgHoldView] = useState(null);
  const [holdListOpen, setHoldListOpen] = useState(false); // "Choose a Shabad yourself" unfolded
  useEffect(() => setHoldListOpen(false), [ngHoldView]);
  // The Guru Sahib's name listed first among what may come next (its place in dhanguruStrings), or null.
  const [nameListed, setNameListed] = useState(null);
  const ngSetHold = (kind) => {
    const ng = ngRef.current;
    const prev = ng.hold ? ng.hold.kind : null;
    if (prev === kind) return;
    ng.hold = kind ? { kind, since: Date.now() } : null;
    ng.strongSeen = null;
    ng.heldLines = null;
    ng.searched = false;
    ng.talkSince = null;
    if (prev && !kind) {
      ng.talkRecent = Date.now();
      ng.recentKind = prev;
    }
    // The Shabad on screen when the Ardas began, and its lines (see the lock gate).
    if (kind && !prev) {
      const recentArdas = ng.recentKind === 'ardas' && !!ng.talkRecent;
      holdRaised(
        ng,
        currentShabadIdRef.current,
        curLinesComparedRef.current || [],
        kind === 'ardas' && recentArdas && Date.now() - ng.talkRecent < NG_ARDAS_RECENT_MS,
      );
    }
    sessionLog.logEvent('not_gurbani_hold', {
      session: sessionIdRef.current || ng.session,
      kind,
      from: prev,
    });
    // A talk hold shows its card too ("Katha or an announcement is
    // going on"), as the Ardas hold does and as it did before 10.0.7.
    try {
      setNgHoldView(kind);
    } catch (_) {
      /* panel closing */
    }
  };
  const isMiscSlideRef = useRef(false);
  const miscSlideText = useStoreState((state) => state.navigator.miscSlideText);
  const isAnnouncement = useStoreState((state) => state.navigator.isAnnouncement);
  // Read through a ref: Stop and the lock path are stable callbacks from an earlier render.
  const ngScreenStateRef = useRef({});
  ngScreenStateRef.current = { isCeremonyBani };
  // How long after the Shabad on screen was last sung the Simran slide may go up, or 0 for the long
  // wait (NG_SIMRAN_FIT_MS): a Shabad or Bani with ਵਾਹਿਗੁਰੂ in its own pangtis, read as written.
  const ngWaheguruIn = useRef({ lines: null, has: true });
  const ngSimranWait = () => {
    const lines = curProfileRef.current && curProfileRef.current.rawLines; // eslint-disable-line no-use-before-define
    if (!(NG_SIMRAN_WAIT_MS > 0) || !lines || !lines.length) return 0;
    if (ngWaheguruIn.current.lines !== lines) {
      ngWaheguruIn.current = {
        lines,
        has: lines.some((v) => hasWaheguru(anvaad.unicode(v || ''))),
      };
    }
    return ngWaheguruIn.current.has ? 0 : NG_SIMRAN_WAIT_MS;
  };
  // Does the Shabad or Bani on screen have a Guru Sahib's name in its own pangtis? Then the name heard is
  // that Gurbani.
  const ngNameInShabad = (guru) => {
    const verses = curProfileRef.current && curProfileRef.current.verses; // eslint-disable-line no-use-before-define
    return !!verses && hasGuruName(verses.map((v) => v.verseId), guru);
  };
  // ...unless the name alone is what is sung: again and again, and for NG_NAME_ALONE_MS nothing of the pangtis
  // on screen but the name.
  const ngNameAlone = (guru, now) =>
    now - Math.max(ngRef.current.lastOwn, curSinceRef.current || 0) > NG_NAME_ALONE_MS && // eslint-disable-line no-use-before-define
    nameJaap(ngRef.current.names, now, guru);
  // Is this transcript the name heard last and nothing more? Compared with the text of that name's slide,
  // twice over: a transcript is often the end of one and the start of the next.
  const ngOnlyName = (heard, guru) => {
    const slide = new Compared(anvaad.unicode(guruSlide(guru)));
    return (
      maxLineScore(heard, [new ComparedJoin([slide, slide])], SWITCH_CAND_MIN_LINE_CHARS) >=
      NG_NAME_FIT
    );
  };
  // Is this transcript a pangti on screen (s: how well it matches) with more than the name heard last?
  // Too short a transcript does not say.
  const ngMoreThanName = (heard, s) => {
    const guru = nameHeardLast(ngRef.current.names);
    if (s < NG_FIT) return false;
    if (guru == null || !ngNameInShabad(guru)) return true;
    return heard.length >= CALL_MIN_HEARD && !ngOnlyName(heard, guru);
  };
  // Is the misc slide on screen still ours? Dismissed (isMiscSlide off) or replaced by the
  // sevadaar's own slide (an announcement, Dhan Guru, a controller slide: see the effect below).
  const ngSlideStillOurs = () => isMiscSlideRef.current;
  // Is the screen showing what Autopilot put there (no ceremony, no Shabad or Bani the
  // sevadaar opened by hand)? Nothing is on the real screen in shadow mode.
  const ngScreenOurs = () => {
    if (shadowing()) return true;
    // eslint-disable-next-line no-use-before-define
    if (screenLostRef.current || ngScreenStateRef.current.isCeremonyBani) return false;
    const sc = vfScreenRef.current;
    return sc.screenKey == null || sc.appKey == null || sc.screenKey === sc.appKey;
  };
  const ngKathaStarts = () => {
    ngRef.current.katha = { moves: 0 };
  };
  // The sevadaar chose what is on screen while someone speaks (took our slide down, put up their own,
  // moved to a pangti): no slide over it before the speaking is over (spokenOver).
  const ngSevadaarChose = () => {
    const ng = ngRef.current;
    if (ng.hold && ng.hold.kind === 'ardas') return; // the Hukamnama is to be found after it
    const talk = !!ng.hold && ng.hold.kind === 'talk';
    if (!talk && !ng.katha && !spokenOn(ng.sm, Date.now())) return;
    ng.spokenSkip = true;
    ng.chosen = { moves: 0 };
    ng.katha = null;
  };
  // The follower is at the next pangti: read on, what is on screen is neither a quote nor only explained.
  const ngKathaNext = () => {
    const ng = ngRef.current;
    if (ng.katha && !ng.ours) {
      ng.katha = kathaMove(ng.katha);
      if (kathaRead(ng.katha)) ng.katha = null;
    }
    if (ng.chosen) {
      ng.chosen = kathaMove(ng.chosen);
      if (kathaRead(ng.chosen)) ng.chosen = null;
    }
  };
  const ngTakeDown = (why) => {
    const ng = ngRef.current;
    ng.followMoves = [];
    // (During a lock Autopilot's own Shabad clears the slide: not the sevadaar.)
    if (why === 'sevadaar' && !lockingRef.current) ngSevadaarChose();
    if (ng.hold) ngSetHold(null);
    if (!ng.ours) return;
    ng.ours = false;
    ng.quietUp = false;
    // Not again until this Simran is over; but when the Shabad was heard again, Simran may well go on
    // after the pangti, and the wait for the Shabad's last fit is enough.
    if (ng.simranUp && !(NG_SIMRAN_WAIT_MS > 0 && (why === 'gurbani' || why === 'simran_over')))
      ng.simranSkip = true;
    ng.simranUp = false;
    if (ng.guru != null && why === 'sevadaar') ng.guruSkip = true;
    ng.guru = null;
    ng.back = 0;
    if (!ngSlideStillOurs()) return; // the sevadaar replaced or dismissed it: leave theirs
    sessionLog.logEvent('not_gurbani', {
      session: sessionIdRef.current || ng.session,
      visible: false,
      why,
    });
    try {
      setIsMiscSlide(false);
      isMiscSlideRef.current = false;
    } catch (_) {
      /* store closing */
    }
  };
  // Loudness of the last ~3 s of audio the loop has processed (80th percentile of chunk rms).
  const ngLevel = () => {
    const recent = ngRef.current.levels.map((x) => x.rms).sort((a, b) => a - b);
    return recent.length ? recent[Math.floor(recent.length * 0.8)] : 0;
  };
  const ngNoteLevel = (pcm, now) => {
    let e = 0;
    for (let i = 0; i < pcm.length; i += 1) e += pcm[i] * pcm[i];
    const lv = ngRef.current.levels;
    lv.push({ t: now, rms: Math.sqrt(e / (pcm.length || 1)) });
    while (lv.length && now - lv[0].t > 3000) lv.shift();
  };
  // One step of the not-Gurbani slide. d: { hop, s, word } for a decode (s: how well it fits
  // the Shabad on screen; word: words, not letters), { follow } for the follower moving on, or
  // null for an audio chunk (pcm). Only
  // while Khalis Autopilot follows a Shabad it put on screen; never during a crossed Akhand
  // Paath; never over a slide it did not put up; only ever takes down its own slide.
  // Every NG_SM_WINDOW_S of audio the loop processes goes to the speech-music classifier (one
  // at a time; nothing when the model is not loaded). Results: { t, plain } for NG_TALK_MS.
  const ngFeedSpeech = (pcm, now) => {
    const sm = engine.speechMusic;
    const ng = ngRef.current;
    if (!sm) return;
    if (!sm.loaded()) {
      sm.ensure();
      return;
    }
    const sr = sampleRateRef.current || 48000;
    ng.smBuf.push(pcm);
    ng.smSamples += pcm.length;
    if (ng.smSamples < sr * NG_SM_WINDOW_S) return;
    const buf = new Float32Array(ng.smSamples);
    let o = 0;
    ng.smBuf.forEach((c) => {
      buf.set(c, o);
      o += c.length;
    });
    ng.smBuf = [];
    ng.smSamples = 0;
    if (ng.smBusy) return;
    ng.smBusy = true;
    sm.classify(buf, sr)
      .then((r) => {
        if (r && ngRef.current.sm === ng.sm) {
          ng.sm.push({
            t: now,
            plain: ngPlainSpeech(r),
            sung: ngSung(r),
            voice: r.speech + r.singing >= 0.15,
            tabla: r.tabla,
            v: r.speech + r.singing,
          });
          // Paath sung as kirtan: the next pangti speed is for reading only.
          engine.setPaathSung(paathVoiceRef.current.hear(ng.sm[ng.sm.length - 1]));
          // Logging only: the classifier window as the trace sees it (session log, and the bench
          // trace when the replay driver provides __recordSm).
          const smEv = {
            speech: r.speech,
            singing: r.singing,
            music: r.music,
            ...ng.sm[ng.sm.length - 1],
          };
          sessionLog.logEvent('sm', { session: sessionIdRef.current, ...smEv });
          // eslint-disable-next-line no-undef
          if (typeof __recordSm === 'function') __recordSm(smEv);
          while (ng.sm.length && now - ng.sm[0].t > NG_KEEP_MS) ng.sm.shift();
          // Singing is back (kirtan, or paath read together): Autopilot chooses again from a
          // fresh search (the Shabad from before may not be the one being sung). Our slide
          // stays until the search locks a Shabad.
          // Already on an Ardas pangti (locked a moment before the speech was clear): Ardas.
          if (
            !ng.hold &&
            phaseRef.current === 'following' &&
            // (a known pangti: a Shabad with an Ardas span needs its line)
            // eslint-disable-next-line no-use-before-define
            (lastVerseRef.current != null ||
              NG_ARDAS_SHABADS[currentShabadIdRef.current] === null) &&
            // eslint-disable-next-line no-use-before-define
            ngArdasNow({ shabadId: currentShabadIdRef.current, verseId: lastVerseRef.current }) &&
            // eslint-disable-next-line no-use-before-define
            ngScreenOurs()
          ) {
            sessionLog.logEvent('ardas_detected', {
              session: sessionIdRef.current,
              shabadId: currentShabadIdRef.current,
              on: 'following',
            });
            ardasSeen(ng, Date.now());
            // eslint-disable-next-line no-use-before-define
            ngRaise('ardas', 'ardas');
          }
          // eslint-disable-next-line no-use-before-define
          if (ng.hold && Date.now() - ng.hold.since >= NG_ARDAS_MIN_MS && ngSungLong()) {
            ngSetHold(null);
            // (Not after a pause in a Bani being followed: it resumes where it was; and never
            // under a lock that is still committing.)
            if (
              ng.ours &&
              phaseRef.current === 'following' &&
              // eslint-disable-next-line no-use-before-define
              baniIdOf(currentShabadIdRef.current) == null &&
              !lockingRef.current &&
              ngEnterSearchingRef.current
            ) {
              sessionLog.logEvent('hold_end', { session: sessionIdRef.current, why: 'singing' });
              ngEnterSearchingRef.current();
            }
          }
        }
      })
      .catch(() => {})
      .then(() => {
        ng.smBusy = false;
      });
  };
  // Sung for the last NG_SUNG_END windows (about 10 s): kirtan has started. (The sangat's
  // responses during Ardas score as sung for a window or two; they never end the hold.)
  const ngSungLong = () => {
    const now = Date.now();
    const recent = ngRef.current.sm.filter(
      (x) => now - x.t <= (NG_SUNG_END + 0.5) * NG_SM_WINDOW_S * 1000,
    );
    return recent.length >= NG_SUNG_END && recent.slice(-NG_SUNG_END).every((x) => x.sung);
  };
  // Put up our Waheguru slide (or take over the seeking slide, also Waheguru) and hold.
  const ngRaise = (why, kind) => {
    const ng = ngRef.current;
    // A hold (Autopilot choosing nothing else) only with the classifier: without it nothing
    // could tell when singing returns. The slide itself works as before. (Not again within
    // NG_HOLD_MAX_MS of the failsafe cap ending one.)
    const canHold =
      !!(engine.speechMusic && engine.speechMusic.loaded()) &&
      !(Date.now() < (ng.noHoldUntil || 0));
    ngSetHold(canHold ? kind : null);
    if (why === 'talk' || why === 'spoken') ngKathaStarts();
    if (kind === 'ardas') {
      // The katha before the Ardas is over: the Hukamnama after it is not a pangti said in that katha.
      ng.katha = null;
      ng.chosen = null;
      ng.spokenSkip = false;
    }
    // Katha under Akhand Paath following: the reading has stopped; the next Shabad or
    // reading found starts afresh.
    if (kind === 'talk' && paathSeqRef.current && paathSeqRef.current.on) {
      paathSeqRef.current = { ...PAATH_SEQ_OFF };
      seqNextRef.current = null;
    }
    if (kind === 'ardas') showKeptSlide();
    if (ng.ours) return;
    ng.followMoves = [];
    if (seekingRef.current) {
      seekingRef.current = false; // the seeking slide is the same Waheguru slide: ours now
      ng.ours = true;
    } else if (isMiscSlideRef.current) {
      return; // the sevadaar's own slide is up: leave it, but hold
    }
    ng.back = 0;
    ng.session = sessionIdRef.current; // Stop logs the take-down after the session id is gone
    sessionLog.logEvent('not_gurbani', {
      session: sessionIdRef.current,
      visible: true,
      why,
      kind,
      shabadId: currentShabadIdRef.current,
      pause: pauseSlideRef.current, // not 0: the last pangti may stay in its place (pangti_kept)
    });
    if (ng.ours) return;
    ng.ours = true;
    try {
      // A plain Waheguru slide, not in announcement style (as the Waheguru button does).
      if (!shadowing() && navActions.setIsAnnouncement) navActions.setIsAnnouncement(false);
      setMiscSlideText(ng.guru == null ? slideStrings.waheguru : guruSlide(ng.guru));
      setIsMiscSlide(true, kind === 'ardas' || ng.guru != null); // a name that is said is no pause
      isMiscSlideRef.current = true;
    } catch (_) {
      ng.ours = false;
    }
  };
  // Our slide, already up, changes to this Guru Sahib's name, or (null) to Waheguru. Kept back for the last
  // pangti (pauseSlide.js), it goes up for a name, and after the name the pangti is back; not in an Ardas.
  const ngSlideTo = (guru) => {
    const { hold, keptUnder } = ngRef.current;
    ngRef.current.keptUnder = guru != null && (keptUnder || keptRef.current.on);
    ngRef.current.guru = guru;
    ngRef.current.back = 0;
    try {
      if (guru == null && !(hold && hold.kind === 'ardas') && keepPangtiAgain(keptUnder)) return;
      if (!shadowing() && navActions.setIsAnnouncement) navActions.setIsAnnouncement(false);
      setMiscSlideText(guru == null ? slideStrings.waheguru : guruSlide(guru));
      if (keptRef.current.on) setIsMiscSlide(true, true);
    } catch (_) {
      /* store closing */
    }
  };
  // While searching: a Shabad the sevadaar opened before Autopilot found one is theirs, leave it.
  const ngTheirShabad = () => {
    const { screenKey, appKey } = vfScreenRef.current;
    return !shadowing() && screenKey != null && screenKey !== appKey;
  };
  // The slide of this name goes up, or takes the place of ours that is up.
  const ngNameUp = (guru) => {
    const ng = ngRef.current;
    ng.nameAlone = false;
    ng.nameSaidAt = Date.now();
    if (!ng.ours) ng.keptUnder = false;
    if (ng.ours) {
      ng.guruOver = !ng.simranUp; // a Simran's slide goes when the singing of both is over
      ng.simranUp = false;
      ngSlideTo(guru);
      return;
    }
    if (!isMiscSlideRef.current) seekingRef.current = false; // the sevadaar closed the seeking slide
    ng.guruOver = false;
    ng.guru = guru;
    ngRaise('guru', null);
    if (ng.ours) ngSlideTo(guru); // the seeking slide was up already, with Waheguru
    else ng.guru = null;
  };
  // A Guru Sahib's name said or sung with Dhan: the slide of that name, in place of Waheguru or of a Shabad
  // that is not being sung. Never during an Ardas, over the sevadaar's own slide, or while the pangtis on
  // screen are what is sung. Someone speaking says the names in passing: then only a name said again and again.
  const ngGuruStep = (now) => {
    const ng = ngRef.current;
    if (namesOver(ng.names, now)) ng.guruSkip = false;
    if (!autopilotRef.current || lockingRef.current) return;
    const following = phaseRef.current === 'following';
    if (ng.hold && ng.hold.kind === 'ardas') {
      if (ng.ours && ng.guru != null) ngSlideTo(null);
      return;
    }
    const speaking = !!ng.katha || !!ng.hold || spokenOn(ng.sm, now);
    // Waheguru in a row after the name: the Waheguru slide's turn.
    const wahegurus =
      ng.simran.rowNow &&
      ng.simran.row >= NG_NAME_WAHEGURU_ROW &&
      wahegurusTurn(ng.names, now);
    const guru = wahegurus ? null : guruNow(ng.names, now, speaking);
    if (ng.ours && ng.guru != null) {
      // Someone speaking: a name in passing now and then does not keep the slide up.
      if (guru != null || !speaking || nameKept(ng.names, now, ng.guru)) ng.nameSaidAt = now;
      const passing = speaking && now - ng.nameSaidAt >= PASSING_MS;
      if (guru != null && guru !== ng.guru) ngSlideTo(guru);
      else if (wahegurus) {
        ngSlideTo(null);
        ng.simranUp = !ng.guruOver;
      } else if (passing || namesOver(ng.names, now)) {
        if (ng.guruOver || ng.katha || ng.hold || !following) ngSlideTo(null);
        else ngTakeDown('name_over');
      }
      return;
    }
    if (guru == null || ng.guruSkip) return;
    const alone = following && ngNameInShabad(guru);
    if (alone && !ngNameAlone(guru, now)) return;
    if (!ng.ours) {
      if (isMiscSlideRef.current && !seekingRef.current) return; // the sevadaar's own slide
      if (ng.hold || !ngScreenOurs()) return;
      if (following) {
        if (paathSeqRef.current && paathSeqRef.current.on) return;
        if (!alone && now - ng.lastSung <= NG_SIMRAN_ROW_FIT_MS) return; // not as the pangti is sung
      } else if (ngTheirShabad()) return;
    }
    sessionLog.logEvent('guru_name', {
      session: sessionIdRef.current,
      guru: guru + 1,
      shabadId: currentShabadIdRef.current,
      phase: phaseRef.current,
    });
    ngNameUp(guru);
    ng.nameAlone = alone && ng.guru != null;
  };
  // The name for the panel's list: not during an Ardas or an Akhand Paath, nor while the Shabad on screen
  // has it in its own pangtis or is one the sevadaar opened (a ceremony too): no slide would stay over that.
  const ngListName = (now) => {
    const ng = ngRef.current;
    const guru = guruListed(ng.names, now);
    const no =
      (ng.hold && ng.hold.kind === 'ardas') ||
      (paathSeqRef.current && paathSeqRef.current.on) ||
      ngTheirShabad() ||
      (phaseRef.current === 'following' && (!ngScreenOurs() || ngNameInShabad(guru)));
    ng.listed = no ? null : guru;
    setNameListed(ng.listed);
  };
  // The sevadaar chose the name in that list: its slide now, in place of whatever is up.
  const pickName = (guru) => {
    if (!autopilotRef.current || lockingRef.current) return;
    if (ngTheirShabad() || (phaseRef.current === 'following' && !ngScreenOurs())) return; // opened since the list was drawn
    const ng = ngRef.current;
    const now = Date.now();
    sessionLog.logEvent('guru_name', {
      session: sessionIdRef.current,
      guru: guru + 1,
      shabadId: currentShabadIdRef.current,
      phase: phaseRef.current,
      by: 'sevadaar',
    });
    namePicked(ng.names, now);
    ng.guruSkip = false;
    if (!ng.ours && !seekingRef.current) isMiscSlideRef.current = false; // their own slide: they chose this one
    ngNameUp(guru);
  };
  // Voiced but not sung right now, on positive evidence: the classifier has fresh windows
  // (about 4 s) that hear a voice (speaking or reciting) and no singing or music. (A silent
  // pause is not evidence; without the classifier: unknown, so never.)
  const ngNotSungNow = () => {
    const now = Date.now();
    const recent = ngRef.current.sm.filter((x) => now - x.t <= 2.5 * NG_SM_WINDOW_S * 1000);
    return recent.length >= 2 && recent.slice(-2).every((x) => !x.sung && x.voice);
  };
  // ...and, for the Ardas Shabad proposed by a cold search, only "not sung" (the voice flag
  // misses the sevadaar's Ardas voice over the hall for a window or two; Renton 27 Oct: the
  // Ardas Shabad opened for 8 s before the hold).
  const ngNotSungLoose = () => {
    const now = Date.now();
    const recent = ngRef.current.sm.filter((x) => now - x.t <= 2.5 * NG_SM_WINDOW_S * 1000);
    return recent.length >= 2 && recent.slice(-2).every((x) => !x.sung);
  };
  // Ardas: an Ardas pangti, outside a Sukhmani Sahib or Akhand Paath reading, and not sung
  // (sung, it is kirtan of the Shabad). The sangat recites the pauri together, chant-like:
  // neither plain speech nor singing to the classifier.
  const ngArdasNow = (c) =>
    ngArdasMarker(c) &&
    autopilotRef.current &&
    !(paathSeqRef.current && paathSeqRef.current.on) &&
    // eslint-disable-next-line no-use-before-define
    !(curBaniShabadsRef.current && curBaniShabadsRef.current.has(c.shabadId)) &&
    (ngNotSungNow() || (phaseRef.current !== 'following' && ngNotSungLoose()));
  // The audio heard lately matches a line of the Shabad from before the Ardas: kirtan going on
  // with it (the search drifting back to it over a read Hukamnama scores far lower).
  const ngBeforeHeard = () => {
    const ng = ngRef.current;
    if (!ng.lastHyp || !ng.beforeLines || !ng.beforeLines.length) return false;
    return maxLineScore(ng.lastHyp, ng.beforeLines, SWITCH_CAND_MIN_LINE_CHARS) >= NG_BEFORE_FIT;
  };
  // Does this candidate's pangti clearly match the latest transcript (NG_HOLD_EXIT_SCORE)?
  const ngCandHeard = (cand) => {
    try {
      const { texts } = ngRef.current;
      const last = texts[texts.length - 1];
      if (!last || typeof cand.verse !== 'string') return false;
      const line = new Compared(anvaad.unicode(cand.verse));
      return (
        maxLineScore(heardForComparing(last.text), [line], SWITCH_CAND_MIN_LINE_CHARS) >=
        NG_HOLD_EXIT_SCORE
      );
    } catch (_) {
      return false;
    }
  };
  // Is all of this pangti heard, not only some words of it (a Guru Sahib's name)?
  // (Or a part of it that is more than the name: sung slowly, a long pangti is never in one transcript.)
  const ngWholePangti = (verse) => {
    const { texts, names } = ngRef.current;
    if (!texts.length || typeof verse !== 'string') return false;
    const heard = heardForComparing(texts[texts.length - 1].text);
    const line = new Compared(anvaad.unicode(verse));
    const guru = nameHeardLast(names);
    return (
      (heard.length >= WHOLE_PANGTI * line.length ||
        (guru != null && heard.length >= CALL_MIN_HEARD && !ngOnlyName(heard, guru))) &&
      maxLineScore(heard, [line], SWITCH_CAND_MIN_LINE_CHARS) >= CALL_FIT_SHABAD
    );
  };
  // How well the latest transcript, without a call's own words, matches this pangti (0 to 1).
  // (Or without the words of a Guru Sahib's name: besideName.)
  const ngBesideCall = (verse, without = besideCall) => {
    const { texts } = ngRef.current;
    const last = texts[texts.length - 1];
    const beside = last ? heardForComparing(without(last.text)) : '';
    if (beside.length < CALL_MIN_HEARD || typeof verse !== 'string') return 0;
    const line = new Compared(anvaad.unicode(verse));
    return maxLineScore(beside, [line], SWITCH_CAND_MIN_LINE_CHARS);
  };
  // A Jaikara or Fateh is heard (CALL_HOLD): does the screen stay where it is, instead of moving to
  // this line of the Shabad or Bani on screen?
  const ngCallHoldsLine = (out) => {
    if (CALL_HOLD <= 0) return false;
    const ng = ngRef.current;
    const now = Date.now();
    const calling = callNow(ng.simran, now);
    const drift = ng.callDrift;
    if (!calling && !(drift && drift.verseId === out.verseId && now - drift.t <= CALL_DRIFT_MS)) {
      return false;
    }
    const prof = curProfileRef.current;
    const verse = ((prof && prof.rawLines) || [])[out.lineIndex];
    if (typeof verse !== 'string') return calling;
    if (calling && fatehLine(anvaad.unicode(verse))) return false;
    if (ngBesideCall(verse) >= CALL_FIT_LINE) return false;
    if (calling) {
      if (!drift || drift.verseId !== out.verseId) {
        sessionLog.logEvent('call_hold', {
          session: sessionIdRef.current,
          shabadId: currentShabadIdRef.current,
          stay: lastVerseRef.current, // eslint-disable-line no-use-before-define
          verseId: out.verseId,
        });
      }
      ng.callDrift = { verseId: out.verseId, t: now };
    }
    return true;
  };
  // Every Autopilot lock passes here first (the sevadaar's own picks do not). True: blocked.
  const ngGateLock = (cand, opts = {}) => {
    try {
      const ng = ngRef.current;
      const now = Date.now();
      const marker = ngArdasMarker(cand);
      if (marker && ngArdasNow(cand)) {
        // eslint-disable-next-line no-use-before-define
        if (!ngScreenOurs()) return true; // the sevadaar's Bani or ceremony: never covered
        if (!ng.hold || ng.hold.kind !== 'ardas') {
          sessionLog.logEvent('ardas_detected', {
            session: sessionIdRef.current,
            shabadId: cand.shabadId,
            verseId: cand.verseId,
          });
        }
        ardasSeen(ng, now);
        ngRaise('ardas', 'ardas');
        return true;
      }
      if (
        ngFatehMarker(cand) &&
        autopilotRef.current &&
        !(paathSeqRef.current && paathSeqRef.current.on) &&
        ngNotSungNow()
      ) {
        return true; // a heading that is only the Fateh: never a Shabad to open
      }
      // A Jaikara or the Fateh is heard (CALL_HOLD): no other Shabad or Bani opens over it, unless its
      // pangti is clearly heard beside the call. Never the Akhand Paath reading moving on.
      if (
        CALL_HOLD > 0 &&
        !opts.window &&
        cand.shabadId !== currentShabadIdRef.current &&
        callNow(ng.simran, now) &&
        ngBesideCall(cand.verse) < CALL_FIT_SHABAD
      ) {
        switchCandRef.current = null; // the switch judge starts over
        backstopRef.current = null;
        if (opts.promote) seqReadRef.current.fired = false; // the Bani being read opens at a later pangti
        if (now - ng.holdLogAt > 5000) {
          ng.holdLogAt = now;
          sessionLog.logEvent('call_block', { session: sessionIdRef.current, to: cand.shabadId });
        }
        return true;
      }
      // A Guru Sahib's name is said with Dhan: no other Shabad or Bani opens over it, unless its pangti is
      // clearly heard beside the name, or has that very name itself and all of it is heard. Between two
      // names, the slide still up, that holds for a pangti with the same words as the names; any other
      // Shabad opens as always.
      if (
        !opts.promote &&
        !opts.window &&
        cand.shabadId !== currentShabadIdRef.current &&
        !(paathSeqRef.current && paathSeqRef.current.on) &&
        ((isNameOfVerse(ng.names, now, cand.verseId) && !ngWholePangti(cand.verse)) ||
          ((guruNow(ng.names, now, spokenOn(ng.sm, now)) != null ||
            (ng.ours &&
              ng.guru != null &&
              !namesOver(ng.names, now) &&
              sharesNameWords(anvaad.unicode(cand.verse || '')))) &&
            !nameOfVerse(ng.names, cand.verseId) &&
            ngBesideCall(cand.verse, besideName) < CALL_FIT_SHABAD))
      ) {
        switchCandRef.current = null; // the switch judge starts over
        backstopRef.current = null;
        if (now - ng.holdLogAt > 5000) {
          ng.holdLogAt = now;
          sessionLog.logEvent('name_block', { session: sessionIdRef.current, to: cand.shabadId });
        }
        return true;
      }
      // Simran check at the one gate every automatic Shabad change passes (SIMRAN_MODE): a pangti that is
      // mostly Waheguru opens no other Shabad while Waheguru was heard in the last SIMRAN_MODE_W s; while
      // Simran is heard, no other Shabad opens unless its pangti clearly matches what was heard.
      if (
        SIMRAN_MODE > 0 &&
        !opts.promote &&
        !opts.window &&
        cand.shabadId !== currentShabadIdRef.current &&
        (waheguruLineText(anvaad.unicode(cand.verse || ''))
          ? ng.simran.heard.some((x) => x.has && now - x.t <= SIMRAN_MODE_W * 1000)
          : simranHeard(ng.simran, now) && !ngCandHeard(cand))
      ) {
        // the switch judge starts over instead of holding a won slot for this candidate
        switchCandRef.current = null;
        backstopRef.current = null;
        if (now - ng.holdLogAt > 5000) {
          ng.holdLogAt = now;
          sessionLog.logEvent('simran_block', { session: sessionIdRef.current, to: cand.shabadId });
        }
        return true;
      }
      // Waheguru Simran: no Shabad is opened over it (Renton: a Shabad of Bhai Nand Lal Ji went up
      // 25 s into the sangat's Simran; its pangti matched what was heard at 0.44-0.60), unless its
      // pangti is clearly what is being sung (Akhand Kirtan, where ਵਾਹਿਗੁਰੂ runs through the
      // singing) and is not itself mostly ਵਾਹਿਗੁਰੂ. While following, no switch either until the
      // Simran is over (a laptop mic in Simran after Japji Sahib: a Bhatt Swaiye with the ਵਾਹਿਗੁਰੂ
      // refrain replaced the Waheguru slide, during the Simran and just after it): none while our
      // Simran slide is up unless its pangti is clearly sung, and never to a mostly-ਵਾਹਿਗੁਰੂ pangti
      // while Waheguru is heard. A first Shabad after the sangat's Simran is not held back longer
      // than before. Never the Shabad or Bani on screen moving on, and never in Akhand Paath.
      const following = phaseRef.current === 'following';
      const refrainLine = waheguruLine(anvaad.unicode(cand.verse));
      const candHeard = ngCandHeard(cand);
      if (
        !(
          following &&
          (opts.promote || opts.window || cand.shabadId === currentShabadIdRef.current)
        ) &&
        !(following && paathSeqRef.current && paathSeqRef.current.on) &&
        ((simranNow(ng.simran, now) && (!candHeard || refrainLine)) ||
          (following &&
            ((refrainLine && (ng.simran.on || simranHeard(ng.simran, now))) ||
              (ng.ours && ng.simranUp && !candHeard))))
      ) {
        if (now - ng.holdLogAt > 5000) {
          ng.holdLogAt = now;
          sessionLog.logEvent('simran_block', {
            session: sessionIdRef.current,
            to: cand.shabadId,
            phase: phaseRef.current,
          });
        }
        return true;
      }
      // Katha: only a pangti that is clearly the one heard is shown, or a Shabad read on pangti after pangti.
      // Over what the sevadaar chose, only a Shabad read on: a pangti quoted does not replace it.
      // Not while someone sings: then the Shabad is found as always. Never the reading itself moving on.
      if (
        (ng.katha || ng.chosen) &&
        (!ng.hold || ng.hold.kind === 'talk') &&
        !opts.promote &&
        !opts.window &&
        !(paathSeqRef.current && paathSeqRef.current.on) &&
        cand.shabadId !== currentShabadIdRef.current &&
        spokenOn(ng.sm, now) &&
        !(candHeard && !ng.chosen) &&
        !heldReadOn(ng, cand, now)
      ) {
        // the switch judge starts over instead of holding a won slot for this candidate
        switchCandRef.current = null;
        backstopRef.current = null;
        if (now - ng.holdLogAt > 5000) {
          ng.holdLogAt = now;
          sessionLog.logEvent('hold_block', {
            session: sessionIdRef.current,
            kind: 'katha',
            to: cand.shabadId,
          });
        }
        return true;
      }
      if (!ng.hold) return false;
      // The reading itself moving on in the Shabad on screen (paath promote / window).
      if ((opts.promote || opts.window) && cand.shabadId === currentShabadIdRef.current) {
        return false;
      }
      // A first lock (searching) on a Shabad that is not the Ardas, after the Ardas has had
      // its pauri: the Hukamnama, kirtan or paath starting. The search's own bar is enough,
      // except for the Shabad from before the Ardas: kirtan may well go on with it, but the
      // search also drifts back to it (it came back on screen during a read Hukamnama), so
      // the audio has to match its lines.
      if (
        phaseRef.current !== 'following' &&
        !ngArdasShabad(cand.shabadId) &&
        (ng.hold.kind !== 'ardas' || now - ng.hold.since >= NG_ARDAS_MIN_MS) &&
        (cand.shabadId !== ng.before || ngBeforeHeard())
      ) {
        // Ardas: one pangti said within it leaves the Waheguru slide up (ardasHold.js).
        if (ng.hold.kind === 'ardas' && !endsArdas(ng, cand, now)) {
          if (now - ng.holdLogAt > 5000) {
            ng.holdLogAt = now;
            sessionLog.logEvent('hold_block', {
              session: sessionIdRef.current,
              kind: ng.hold.kind,
              to: cand.shabadId,
              why: 'pangti_said',
            });
          }
          return true;
        }
        // Either hold: the Shabad has NG_TALK_PROBATION_MS to be read on (two lines), or it
        // was a pangti quoted in the katha or a Shabad the search found in the Ardas's own
        // words (Renton 27 Oct: three such Shabads, 28 s, 155 s and 36 s into the Ardas), and
        // the hold comes back.
        ng.probation = startProbation(ng, cand.shabadId, now);
        ngSetHold(null);
        return false;
      }
      if (now - ng.holdLogAt > 5000) {
        ng.holdLogAt = now;
        sessionLog.logEvent('hold_block', {
          session: sessionIdRef.current,
          kind: ng.hold.kind,
          to: cand.shabadId,
        });
      }
      return true;
    } catch (_) {
      return false;
    }
  };
  // Katha or an announcement going on right now (see NG_TALK_*). loose: the shorter check
  // after a Shabad found during katha turned out to be a quoted pangti.
  const ngTalkOk = (now, loose = false, win = loose ? NG_TALK_PROBATION_MS : NG_TALK_W) => {
    const ng = ngRef.current;
    if (!autopilotRef.current || ng.hold || ng.spokenSkip) return false;
    if (phaseRef.current !== 'following' && phaseRef.current !== 'searching') return false;
    const lastRead = Math.max(ng.lastProgress || 0, lastAutoDecisionRef.current || 0);
    const reading =
      (paathSeqRef.current && paathSeqRef.current.on) ||
      (followerRef.current && followerRef.current.readBani);
    if (reading && now - lastRead < NG_TALK_SEQ_QUIET_MS) return false;
    if (baniIdOf(currentShabadIdRef.current) != null) return false;
    if (!ngScreenOurs()) return false;
    if (!loose && now - lastAutoDecisionRef.current < NG_TALK_AFTER_LOCK_MS) return false;
    const lo = now - win;
    const sm = ng.sm.filter((x) => x.t >= lo);
    if (sm.length < Math.max(5, Math.round((NG_TALK_MIN_WINDOWS * win) / NG_TALK_W))) return false;
    if (sm.filter((x) => x.voice).length < sm.length * NG_TALK_VOICED) return false;
    if (sm.filter((x) => x.sung).length > sm.length * NG_TALK_SUNG) return false;
    if (ng.progress.filter((t) => t >= lo).length >= (loose ? 2 : 1)) return false;
    if (loose) return true;
    const hops = ng.hops.filter((h) => h.t >= lo);
    if (hops.length && hops.filter((h) => h.fit).length > hops.length * NG_TALK_FIT_SHARE)
      return false;
    const ret = ng.ret.filter((x) => x.t >= lo);
    if (
      ret.length &&
      ret.filter((x) => x.top >= (reading ? NG_RET_HI_READ : NG_RET_HI)).length >
        ret.length * NG_RET_SHARE
    )
      return false;
    return true;
  };
  // A Bani or a reading is followed: it is spoken too, so speech alone says nothing about katha.
  const ngReading = () =>
    baniIdOf(currentShabadIdRef.current) != null ||
    !!(followerRef.current && followerRef.current.readBani) ||
    !!(paathSeqRef.current && paathSeqRef.current.on);
  // Someone speaking over a Shabad (spoken.js): never over a reading.
  const ngSpoken = (now) => {
    const ng = ngRef.current;
    if (ngReading()) return false;
    if (afterArdas(ng, now)) return false; // the Hukamnama is read out: only the 30 s katha check
    return spokenSlide(ng.sm, now, {
      heardAt: Math.max(ng.lastFit, ng.lastProgress),
      lockedAt: Math.max(lastAutoDecisionRef.current || 0, ng.chosenAt),
    });
  };
  // The Ardas goes on after a Shabad was shown during it (ardasHold.js).
  const ngArdasGoesOn = (now) => {
    if (!autopilotRef.current || phaseRef.current !== 'following' || lockingRef.current)
      return false;
    if (baniIdOf(currentShabadIdRef.current) != null) return false;
    // eslint-disable-next-line no-use-before-define
    return ngScreenOurs() && ardasGoesOn(ngRef.current, now);
  };
  const ngTalkCheck = (now) => {
    const ng = ngRef.current;
    // A Shabad found during katha: if the follower does not move on within the probation, it
    // was a pangti quoted in the katha, and the hold comes back at once.
    if (ng.probation && !ng.hold) {
      // The screen moved to another Shabad during the probation (the judge or Pankti Cumulation
      // switched): that is Gurbani being sung, not a quote; the new Shabad gets its own probation
      // (owner, 29 Oct: "katha" came up 3 s after a right switch while singing ਤੂੰ ਮੇਰਾ ਪਿਤਾ).
      if (
        ng.probation.shabadId != null &&
        currentShabadIdRef.current != null &&
        currentShabadIdRef.current !== ng.probation.shabadId
      ) {
        ng.probation = moveProbation(ng.probation, currentShabadIdRef.current, now);
      }
      if (ng.probation.kind === 'ardas') {
        if (ardasReadOn(ng.probation) || ngSungLong()) {
          probationPassed(ng); // read on, or sung
        } else if (ngArdasGoesOn(now)) {
          ng.probation = null;
          sessionLog.logEvent('talk_detected', {
            session: sessionIdRef.current,
            why: 'ardas_goes_on',
          });
          // eslint-disable-next-line no-use-before-define
          ngRaise('ardas', 'ardas');
          return;
        } else if (ardasCheckOver(ng.probation, now)) ng.probation = null;
      } else if (ng.probation.progress >= 2) {
        probationPassed(ng);
      } else if (now >= ng.probation.until) {
        ng.probation = null;
        if (ngTalkOk(now, true)) {
          sessionLog.logEvent('talk_detected', { session: sessionIdRef.current, why: 'quote' });
          // eslint-disable-next-line no-use-before-define
          ngRaise('talk', 'talk');
          return;
        }
      }
    }
    // Shortly after a katha hold ended (a quoted Shabad read out for a few lines), the same
    // checks over a shorter window are enough.
    const recent = !!ng.talkRecent && now - ng.talkRecent < NG_TALK_RECENT_MS;
    const win = recent ? NG_TALK_PROBATION_MS : NG_TALK_W;
    if (!ngTalkOk(now, false, win)) {
      ng.talkSince = null;
      return;
    }
    if (!ng.talkSince) {
      ng.talkSince = now;
      return;
    }
    if (now - ng.talkSince < (recent ? NG_TALK_RETRIG : NG_TALK_TRIG) - win) return;
    ng.talkSince = null;
    // Within two minutes of an Ardas hold that a found Shabad ended: still the Ardas.
    const kind =
      recent && ng.recentKind === 'ardas' && now - ng.talkRecent < NG_ARDAS_RECENT_MS
        ? 'ardas'
        : 'talk';
    sessionLog.logEvent('talk_detected', {
      session: sessionIdRef.current,
      shabadId: currentShabadIdRef.current,
      phase: phaseRef.current,
      kind,
    });
    // eslint-disable-next-line no-use-before-define
    ngRaise(kind, kind);
  };
  const ngTickRef = useRef(null);
  ngTickRef.current = (d, pcm) => {
    try {
      const ng = ngRef.current;
      const now = Date.now();
      if (pcm) ngNoteLevel(pcm, now);
      if (pcm) ngFeedSpeech(pcm, now);
      if (keptRef.current.on && pauseOver(pauseSlideRef.current, keptRef.current.since, now))
        showKeptSlide();
      if (ng.ours && !ngSlideStillOurs()) {
        // Dismissed by the sevadaar (a pangti click; the follower writes no line under our slide): it is
        // not ours any more. Start the clocks again so it does not flash straight back up.
        ng.ours = false;
        ng.back = 0;
        ng.hops = [];
        ng.lastFit = now;
        ng.lastSung = now;
        ng.lastProgress = now;
        ng.quietSkip = !!ng.quietUp;
        ng.quietUp = false;
        ngSevadaarChose(); // not again for this katha
        if (ng.simranUp) ng.simranSkip = true;
        ng.simranUp = false;
        if (ng.guru != null) ng.guruSkip = true;
        ng.guru = null;
        if (ng.hold) ngSetHold(null);
        sessionLog.logEvent('not_gurbani', {
          session: sessionIdRef.current || ng.session,
          visible: false,
          why: 'cleared',
        });
      }
      if (ng.hold && ng.hold.kind === 'ardas') ng.ardasOn = now;
      if (ng.hold) {
        // A hold needs a Waheguru slide on screen (ours, or the sevadaar's own) and ends at
        // the failsafe cap.
        if (!ng.ours && !isMiscSlideRef.current) ngSetHold(null);
        else if (now - ng.hold.since >= NG_HOLD_MAX_MS) {
          ng.noHoldUntil = now + NG_HOLD_MAX_MS;
          ngSetHold(null);
        }
        // Once the pauri is over, the hold goes on with a fresh search: the Hukamnama, kirtan
        // or paath that follows is found the way a Shabad is found cold, instead of being
        // judged against the stale Shabad from before the Ardas (40 s in the owner's test).
        if (
          ng.hold &&
          !ng.searched &&
          now - ng.hold.since >= (ng.hold.kind === 'ardas' ? NG_ARDAS_MIN_MS : 0) &&
          phaseRef.current === 'following' &&
          !lockingRef.current &&
          ngEnterSearchingRef.current
        ) {
          ng.searched = true;
          sessionLog.logEvent('hold_search', { session: sessionIdRef.current });
          ngEnterSearchingRef.current();
        }
      }
      if (!ng.hold) ngTalkCheck(now);
      if (simranStep(ng.simran, now) === 'end' || simranOver(ng.simran, now)) ng.simranSkip = false;
      if (spokenOver(ng.sm, now)) {
        ng.spokenSkip = false;
        ng.chosen = null;
        ng.katha = null;
      } else if (
        // our slide is up already (Simran, a search, a hold singing ended) and someone speaks under it.
        // Not after a quiet room or an Ardas, nor before a Shabad is found: a Hukamnama or a Bani read
        // out is spoken too.
        !ng.katha &&
        !ngReading() &&
        phaseRef.current === 'following' &&
        ng.ours &&
        !ng.quietUp &&
        !(ng.hold && ng.hold.kind === 'ardas') &&
        !afterArdas(ng, now) &&
        spokenOn(ng.sm, now)
      ) {
        ngKathaStarts();
      }
      ngGuruStep(now);
      ngListName(now);
      // Waheguru Simran while searching (before the first Shabad, or searching again): the
      // Waheguru slide too, not a blank screen. Only over a blank screen or what Autopilot put
      // there, never the sevadaar's own; the Shabad found takes it down (the lock).
      if (
        autopilotRef.current &&
        phaseRef.current !== 'following' &&
        ng.simran.on &&
        simranHeard(ng.simran, now) && // still heard: not a short burst before a pause
        !ng.simranSkip &&
        !ng.ours &&
        !ng.hold &&
        !isMiscSlideRef.current &&
        !lockingRef.current &&
        ngScreenOurs() &&
        (vfScreenRef.current.appKey == null || voiceHeard(ng.sm, now)) && // not for instruments alone
        !ngTheirShabad()
      ) {
        ng.simranUp = true;
        sessionLog.logEvent('simran_detected', {
          session: sessionIdRef.current,
          shabadId: currentShabadIdRef.current,
          phase: 'searching',
        });
        ngRaise('simran', null);
      }
      // A pangti said in the katha is over and the katha goes on: the Waheguru slide again, over a Bani that
      // one pangti opened too. Never over an Akhand Paath.
      if (
        ng.katha &&
        autopilotRef.current &&
        phaseRef.current === 'following' &&
        !ng.spokenSkip &&
        !ng.ours &&
        !ng.hold &&
        !isMiscSlideRef.current &&
        !seekingRef.current &&
        !lockingRef.current &&
        ngScreenOurs() &&
        !(paathSeqRef.current && paathSeqRef.current.on) &&
        kathaBack(
          ng.sm,
          now,
          Math.max(ng.lastFit, ng.lastProgress, lastAutoDecisionRef.current || 0),
        )
      ) {
        sessionLog.logEvent('talk_detected', {
          session: sessionIdRef.current,
          shabadId: currentShabadIdRef.current,
          why: 'pangti_said',
        });
        ngRaise('talk', ng.katha.found ? 'talk' : null); // another Shabad was opened: search afresh
      }
      const active =
        autopilotRef.current &&
        phaseRef.current === 'following' &&
        !(paathSeqRef.current.on && paathSeqRef.current.streak >= 1) &&
        ngScreenOurs();
      if (!active) {
        // The sevadaar opened a Bani or a ceremony, Autopilot stopped driving, or an Akhand
        // Paath reading crossed: our slide must not cover it.
        if (phaseRef.current === 'following') {
          if (ng.ours) ngTakeDown('inactive');
          else if (ng.hold && !ngScreenOurs()) ngSetHold(null);
        }
        ng.lastFit = now;
        ng.lastSung = now;
        ng.hops = [];
        ng.back = 0;
        return;
      }
      if (!ng.lastFit) ng.lastFit = now;
      if (!ng.lastSung) ng.lastSung = now;
      // Waheguru Simran or the Fateh said aloud (simran.js) while a Shabad is followed: the Waheguru
      // slide, no hold (the Shabad sung again takes it down, as for kirtan that sings Simran between
      // its pangtis). Simran never while what is heard fits the Shabad on screen (the Bhatt
      // Swaiye's ਵਾਹਿਗੁਰੂ refrain).
      const { fatehAt } = ng.simran;
      const fateh =
        NG_FATEH_SLIDE > 0 &&
        fatehAt &&
        fatehAt !== ng.fatehDone &&
        now - fatehAt >= NG_FATEH_WAIT_MS &&
        now - fatehAt <= NG_FATEH_KEEP_MS &&
        ng.lastFit <= fatehAt &&
        ngNotSungNow(); // a ragi's Fateh between the pangtis while the kirtan goes on: not over

      const free =
        !ng.ours &&
        !ng.hold &&
        !isMiscSlideRef.current &&
        !seekingRef.current &&
        !lockingRef.current;
      if (fateh && free) {
        ng.fatehDone = fatehAt;
        sessionLog.logEvent('fateh_detected', {
          session: sessionIdRef.current,
          shabadId: currentShabadIdRef.current,
        });
        ngRaise('fateh', null);
      } else if (
        free &&
        simranHeard(ng.simran, now) && // heard right now, not a few Waheguru words before a pause
        voiceHeard(ng.sm, now) && // instruments alone also sound like Waheguru to the speech model
        (!ng.simranSkip || (ng.simranSkip === 'lock' && ngSimranWait() > 0)) &&
        (ngSimranWait() > 0
          ? ng.simran.rowNow && // not as the pangti comes back
            ((ng.simran.on && now - ng.lastSung > ngSimranWait()) ||
              (ng.simran.row >= NG_SIMRAN_ROW && now - ng.lastSung > NG_SIMRAN_ROW_FIT_MS))
          : ng.simran.on && now - ng.lastFit > NG_SIMRAN_FIT_MS)
      ) {
        ng.simranUp = true;
        sessionLog.logEvent('simran_detected', {
          session: sessionIdRef.current,
          shabadId: currentShabadIdRef.current,
        });
        ngRaise('simran', null);
      } else if (free && !ng.spokenSkip && ngSpoken(now)) {
        sessionLog.logEvent('talk_detected', {
          session: sessionIdRef.current,
          shabadId: currentShabadIdRef.current,
          why: 'spoken',
        });
        ngRaise('spoken', null); // no hold: Autopilot goes on listening for the Shabad
      } else if (ng.simranUp && ng.ours && !ng.hold && simranGone(ng.simran, now)) {
        // The Simran is over. Someone speaks after it: the slide stays, until the Shabad is heard again.
        // The Shabad is sung again: down now, not after the follower finds its place (clip04: 7.5 s of
        // sung Gurbani under the slide).
        if (!ngReading() && spokenOn(ng.sm, now) && now - ng.lastFit > NG_BACK_MS) {
          ng.simranUp = false;
          ngKathaStarts();
        } else ngTakeDown('simran_over');
      }
      if (d && d.hop) {
        ng.hops.push({ t: now, s: d.s, fit: d.s >= NG_FIT, word: d.word });
        while (ng.hops.length && now - ng.hops[0].t > NG_KEEP_MS) ng.hops.shift();
        if (d.own) ng.lastOwn = now;
        // Simran or a Guru Sahib's name, never this Shabad's own pangti
        ng.heardSimran =
          (!!d.simran && ngSimranWait() > 0) ||
          (ng.nameAlone && ng.guru != null ? !d.own : !!d.name && !ngNameInShabad());
        if (d.s >= NG_FIT) {
          ng.lastFit = now;
          if (!ng.heardSimran) ng.lastSung = now;
          ng.quietUp = false;
          ng.quietSkip = false;
          const lv = ngLevel();
          ng.gurbaniLevel = ng.gurbaniLevel ? ng.gurbaniLevel * 0.9 + lv * 0.1 : lv;
        }
        if (ng.ours) {
          // Only the Shabad on screen heard again, decode after decode, takes the slide down.
          if (d.s < NG_BACK_FIT || ng.heardSimran) ng.back = 0;
          else if (!ng.back) ng.back = now; // since when
          // (Never while the Ardas hold is on: the Shabad on screen may be one the Ardas words
          // matched, and the pauri read aloud fits it, so the slide flickered. The hold ends
          // through sustained singing, a reading found twice, a pick, Stop or the cap.)
          const backMs =
            ng.guru != null || (ng.simranUp && ngSimranWait() > 0) ? NG_SIMRAN_BACK_MS : NG_BACK_MS;
          if (ng.back && now - ng.back >= backMs && !ng.hold) ngTakeDown('gurbani');
        }
      } else if (d) {
        // The follower moved on through the Shabad: Gurbani. With no hold on, three such moves
        // in a row mean this Shabad is being sung or read again: our slide comes down.
        ng.lastFit = now;
        if (!ng.heardSimran) ng.lastSung = now;
        ng.lastProgress = now;
        ng.quietUp = false;
        ng.quietSkip = false;
        ng.progress.push(now);
        while (ng.progress.length && now - ng.progress[0] > NG_KEEP_MS) ng.progress.shift();
        if (ng.probation) ng.probation.progress += 1;
        if (ng.ours && !ng.hold && !ng.heardSimran) {
          ng.followMoves = (ng.followMoves || []).filter((t) => now - t <= 10000);
          ng.followMoves.push(now);
          if (ng.followMoves.length >= 3) ngTakeDown('gurbani');
        }
      } else if (pcm) {
        // An audio chunk: is the room silent, and has it been long enough (NG_QUIET_*)?
        const lv = ng.levels[ng.levels.length - 1];
        if (!lv) return;
        if (ng.floorNow && now - ng.floorNow.t >= NG_FLOOR_BUCKET_MS) {
          const v = ng.floorNow.v.sort((a, b) => a - b);
          ng.floor.push({ t: ng.floorNow.t, q: v[Math.floor(v.length * 0.25)] });
          ng.floorNow = null;
        }
        if (!ng.floorNow) ng.floorNow = { t: now, v: [] };
        ng.floorNow.v.push(lv.rms);
        while (ng.floor.length && now - ng.floor[0].t > NG_FLOOR_MS) ng.floor.shift();
        // A minute of background noise first, so the bar is the room's and not the singing's.
        if (ng.floor.length < 60000 / NG_FLOOR_BUCKET_MS) {
          ng.loudFrom = 0;
          return;
        }
        if (!ng.loudFrom) ng.loudFrom = now; // sound is counted from here
        // Background noise: the 10th percentile of the buckets (one dropout does not set it).
        const qs = ng.floor.map((x) => x.q).sort((a, b) => a - b);
        const floor = qs[Math.floor(qs.length * 0.1)];
        let bar = Math.max(floor * NG_QUIET_FLOOR, VOL_SILENT_RMS);
        if (ng.gurbaniLevel) bar = Math.min(bar, ng.gurbaniLevel * 0.25);
        if (lv.rms >= bar)
          ng.loud.push({ t: now, s: pcm.length / (sampleRateRef.current || 48000) });
        while (ng.loud.length && now - ng.loud[0].t > NG_QUIET_MS) ng.loud.shift();
        if (ng.ours || ng.hold) return;
        // Another slide up, or a Shabad being opened: the quiet is counted afresh after it.
        if (isMiscSlideRef.current || seekingRef.current || lockingRef.current) {
          ng.lastFit = now;
          return;
        }
        // The sevadaar cleared our quiet slide: not again until Gurbani is heard.
        if (ng.quietSkip) return;
        const lastGurbani = Math.max(ng.lastFit, ng.lastProgress, lastAutoDecisionRef.current || 0);
        const quietMs =
          baniIdOf(currentShabadIdRef.current) === SOHILA_BANI ? NG_QUIET_SOHILA_MS : NG_QUIET_MS;
        if (now - lastGurbani < quietMs || now - ng.loudFrom < quietMs) return;
        const loudS = ng.loud.reduce((a, x) => (now - x.t <= quietMs ? a + x.s : a), 0);
        if (loudS > NG_QUIET_LOUD_S) return;
        ng.quietUp = true;
        ngRaise('quiet', null);
      }
    } catch (_) {
      /* the not-Gurbani slide never gets in the way of following */
    }
  };
  const ngTheirSlide = () => {
    if (ngRef.current.ours) {
      ngSevadaarChose(); // closing theirs goes back to the Shabad, not to our slide
      ngRef.current.ours = false;
      ngRef.current.quietUp = false;
      if (ngRef.current.simranUp) ngRef.current.simranSkip = true;
      ngRef.current.simranUp = false;
      if (ngRef.current.guru != null) ngRef.current.guruSkip = true;
      ngRef.current.guru = null;
      ngRef.current.back = 0;
    }
  };
  // What the slide says now.
  const ngNoteSlide = (text, announcement) => {
    const { guru } = ngRef.current;
    if (isOurText(slideStrings, { text, isAnnouncement: announcement, guru })) return;
    // Our seeking slide is always Waheguru: other words over it are the sevadaar's slide, which the search
    // neither takes down nor changes.
    if (text !== slideStrings.waheguru) seekingRef.current = false;
    ngTheirSlide();
  };
  useEffect(() => {
    // The sevadaar put their own slide over ours: it is theirs now, never ours to take down.
    // (In shadow mode our slide is never on the real screen, so the real one says nothing.)
    if (!shadowing()) ngNoteSlide(miscSlideText, isAnnouncement);
  }, [miscSlideText, isAnnouncement]);
  // The sevadaar took over during a hold (cleared the Waheguru slide, or opened a Shabad or Bani
  // by hand): the hold is over and the screen is theirs.
  useEffect(() => {
    if (shadowing() || !ngRef.current.hold) return;
    // (Opening a Shabad or Bani clears the slide too.)
    if (!isMiscSlide && !keptRef.current.on) ngTakeDown('sevadaar');
  }, [isMiscSlide]);
  // While the last pangti is kept in place of our slide, the sevadaar's own slide ends that.
  useEffect(() => {
    if (!isMiscSlide || !keptRef.current.on) return;
    setKept(false);
    seekingRef.current = false; // theirs now: the end of a search must not take it down
    ngTheirSlide();
  }, [isMiscSlide]);
  if (!shadowing()) isMiscSlideRef.current = isMiscSlide || keptRef.current.on;
  // Every recognizer output while following: does it fit the Shabad on screen (scored the way
  // the switch judge scores it)? Cheap and synchronous, so the clock is the same on every PC.
  // The last NG_RET_TEXT_MS of heard text against the whole pangti index, every
  // NG_RET_EVERY_MS, in every phase: ng.ret [{ t, top }] (top: the best line's score).
  const ngRetProbeRef = useRef(null);
  ngRetProbeRef.current = (rout) => {
    try {
      if (!autopilotRef.current) return;
      const ng = ngRef.current;
      const now = Date.now();
      const raw = (rout.text || '').trim();
      if (raw) ng.texts.push({ t: now, text: raw });
      if (raw) noteSimran(ng.simran, now, raw, SIMRAN_MODE > 0, rout.audioSec);
      // By their sound; from the text only for a speech model whose letters cannot be read that way.
      if (rout.names) noteSaid(ng.names, now, rout.names, rout.audioSec);
      else if (raw) noteNames(ng.names, now, raw);
      if (simranHeard(ng.simran, now)) ng.simranLastAt = now; // SWITCH_WAHEGURU_LINE_HOLD_S
      while (ng.texts.length && now - ng.texts[0].t > NG_RET_TEXT_MS) ng.texts.shift();
      if (now - (ng.retAt || 0) < NG_RET_EVERY_MS) return;
      const joined = ng.texts
        .map((x) => x.text)
        .join(' ')
        .trim();
      if (joined.length < 12) return;
      ng.retAt = now;
      const ac = new AbortController();
      // eslint-disable-next-line no-use-before-define
      searchCanonicalText(joined.slice(-120), 3, ac.signal)
        .then((r) => {
          if (ngRef.current !== ng) return;
          ng.ret.push({ t: now, top: r && r[0] ? r[0].score : 0 });
          while (ng.ret.length && now - ng.ret[0].t > NG_KEEP_MS) ng.ret.shift();
        })
        .catch(() => {});
    } catch (_) {
      /* never in the way of following */
    }
  };
  const ngHeardRef = useRef(null);
  ngHeardRef.current = (rout) => {
    try {
      const text = rout.text || '';
      const hyp = heardForComparing(text).slice(-SWITCH_HYP_SLICE);
      ngRef.current.lastHyp = hyp;
      if (hyp.length < SWITCH_HYP_MIN) return;
      const lines = curLinesComparedRef.current || [];
      let all = lines;
      let words = curWordsComparedRef.current || [];
      const cur = curCursorRef.current;
      if (baniIdOf(currentShabadIdRef.current) != null && cur != null) {
        const from = Math.max(0, cur - BANI_CUR_SPAN);
        all = lines.slice(from, cur + BANI_CUR_SPAN + 1);
        words = words.slice(from, cur + BANI_CUR_SPAN + 1);
      }
      const s = Math.max(
        cursorLineScore(hyp, lines, cur, CUR_SCORE_BACK, CUR_SCORE_AHEAD),
        maxLineScore(hyp, all, SWITCH_CAND_MIN_LINE_CHARS),
        orderFreeLineScore(
          tokenize(text).map(heardForComparing).filter(Boolean),
          words,
          SWITCH_CAND_MIN_LINE_CHARS,
        ),
      );
      const wordLike = rout.confidence == null || rout.confidence >= HEARD_MIN_CONF;
      const beside = heardForComparing(besideName(text)).length;
      const name = // a Guru Sahib's name, and hardly anything beside it, or less than the name
        nameIn(text) !== null &&
        (beside < CALL_MIN_HEARD || beside * 2 < heardForComparing(text).length);
      const own = ngMoreThanName(heardForComparing(text), s);
      ngTickRef.current({ hop: true, s, word: wordLike, simran: mostlyWaheguru(text), name, own });
    } catch (_) {
      /* never in the way of following */
    }
  };
  const ctxRef = useRef(null);
  const streamRef = useRef(null);
  // Microphones for the start screen's "Listening through" picker. 'default' and
  // 'communications' are aliases of real devices, so they are not listed; the alias
  // still tells which real device is the system default.
  const [mics, setMics] = useState({ list: [], defaultGroup: null });
  const [micId, setMicId] = useState(readMicPref);
  const micIdRef = useRef(micId);
  micIdRef.current = micId;
  // The microphone the open audio comes from ('' the system default, null: no audio is open).
  const micOpenRef = useRef(null);
  const micHereRef = useRef(null);
  micHereRef.current = (id) => mics.list.some((d) => d.deviceId === id);
  // Whether the open audio is what the chosen microphone gives now. While that one is unplugged, the
  // system default stands in for it; once it is back, the default is no longer the right one.
  const hearsChosenMic = () =>
    micOpenRef.current === null ||
    micOpenRef.current === micIdRef.current ||
    (micOpenRef.current === '' && !micHereRef.current(micIdRef.current));
  // The system has blocked the microphone: the start screen asks for access instead.
  const [micDenied, setMicDenied] = useState(false);
  // The live microphone stream as state, so the hearing meter draws from the first second
  // of a run (a ref alone would wait for the next unrelated re-render).
  const [micStream, setMicStream] = useState(null);
  // Read the system permission. Returns true when it is blocked. An unknown answer
  // (Linux, or no IPC) leaves the current state alone: a capture error decides then.
  const checkMicAccess = useCallback(async () => {
    if (!ipcRenderer || !ipcRenderer.invoke) return false;
    try {
      const access = await ipcRenderer.invoke('voice-follow:mic-access');
      if (access === 'denied' || access === 'restricted') {
        setMicDenied(true);
        return true;
      }
      if (access === 'granted' || access === 'not-determined') setMicDenied(false);
    } catch (e) {
      // Unknown: keep whatever the last capture attempt showed.
    }
    return false;
  }, []);
  // Check when the panel opens, and again whenever the app comes back to the front
  // (the sevadaar may have just allowed it in System Settings).
  useEffect(() => {
    checkMicAccess();
    if (!window.addEventListener) return undefined;
    window.addEventListener('focus', checkMicAccess);
    return () => window.removeEventListener('focus', checkMicAccess);
  }, [checkMicAccess]);
  const nodeRef = useRef(null);
  const srcRef = useRef(null);
  const linesRef = useRef([]); // [{ verseId }] indexed by aligner lineIndex
  const lastVerseRef = useRef(null);
  // The sevadaar moved the line on the main screen (the Shabad pane, arrow keys, a
  // controller): follow on from their pangti. `onScreen` names the content on screen
  // (shabad id, or 'bani:<id>'). The app's own line writes are tagged in mirror().
  const sevadaarLineRef = useRef(null);
  sevadaarLineRef.current = (verseId, onScreen) => {
    const lr = lineRespectRef.current;
    const now = Date.now();
    const f = followerRef.current;
    const cur = currentShabadIdRef.current;
    const following =
      autopilotRef.current &&
      phaseRef.current === 'following' &&
      !lockingRef.current &&
      !shadowing() &&
      !!f &&
      typeof f.seek === 'function';
    const line = f ? lineOfVerse(f.verseIds, verseId, curCursorRef.current) : -1;
    const kind = lr.classify(verseId, {
      now,
      following,
      sameShabad: cur != null && onScreen != null && String(cur) === String(onScreen),
      known: line >= 0,
    });
    if (kind !== 'sevadaar' || verseId === lastVerseRef.current) return;
    const from = lastVerseRef.current;
    const fromLine = lineOfVerse(f.verseIds, from, curCursorRef.current);
    if (!f.seek(line)) return;
    lastVerseRef.current = verseId;
    curCursorRef.current = line;
    if (seqReadRef.current.id === cur) seqReadRef.current.last = line;
    lr.adopt(verseId, line, now, f, fromLine);
    ngRef.current.chosenAt = now;
    ngSevadaarChose(); // the pangti being explained in a katha stays
    setPos({ lineIndex: line, wordIndex: -1, confidence: 1, shabadId: cur });
    const fields = { session: sessionIdRef.current, shabadId: cur, from, to: verseId };
    sessionLog.logEvent('sevadaar_line', fields);
    if (SHADOW_BUILD && shadowBus.active()) shadowBus.note({ type: 'sevadaar_line', ...fields });
  };
  const activeVerseId = useStoreState((state) => state.navigator.activeVerseId);
  useEffect(() => {
    const onScreen = isSundarGutkaBani ? `${BANI_KEY}${sundarGutkaBaniId}` : activeShabadId;
    sevadaarLineRef.current(activeVerseId, onScreen);
  }, [activeVerseId]);
  // The sevadaar's own choice of a Shabad or pangti ends a kept pangti, as it ends the slide. (Autopilot's
  // own writes ended it before they reached the screen: see mirror().)
  useEffect(() => {
    if (shadowing() || !keptRef.current.on) return;
    setKept(false);
    isMiscSlideRef.current = false;
    if (ngRef.current.hold) ngTakeDown('sevadaar');
  }, [activeShabadId, activeVerseId, sundarGutkaBaniId, isSundarGutkaBani, isCeremonyBani]);
  const lockedVerseRef = useRef(null); // { verseId, verse } the current Shabad was locked at
  // A ceremony took the screen while following (see screenTakenByCeremony): the next pangti
  // heard puts the followed Shabad back (projectCurrentRef, set below projectCurrent).
  const screenLostRef = useRef(false);
  const projectCurrentRef = useRef(null);
  const followingKeyRef = useRef(null); // session key: `shabad:<id>` or `bani:<id>`
  // Blind-detect session state (mutable, avoids re-render churn per decode).
  const recognizingRef = useRef(false); // true while blindly identifying a shabad
  const contextEvidenceRef = useRef(null);
  const detectVotesRef = useRef(new Map()); // shabadId -> accumulated vote weight
  const detectRowsRef = useRef(new Map()); // shabadId -> best {verseId, verse, shabadId, rank}
  const detectStableRef = useRef({ id: null, count: 0 }); // leader-stability counter
  const poolStableRef = useRef({ bani: null, count: 0 }); // PAATH_POOL_STABLE counter
  const searchScaleRef = useRef(1); // kirtan pace: this search's hop / today's (see perSearch)
  const emptyStreakRef = useRef(0); // consecutive no-hit decodes (shortlist hold)

  const cleanup = useCallback(() => {
    if (syncAkpViewRef.current) syncAkpViewRef.current(false); // the view back as it was
    sessionRef.current += 1;
    transcriptSeqRef.current += 1;
    transcriptAbortRef.current?.abort();
    transcriptAbortRef.current = null;
    // The retrieval index is per window (warmIndex), never torn down with a run: a new run
    // only resets the retry gate so a build that failed earlier is tried again at once.
    runStartedAtRef.current = Date.now();
    startInFlightRef.current = null;
    lineCacheRef.current = new Map();
    // Detach the worklet handler first so no in-flight chunk pushes into a
    // torn-down engine session.
    if (nodeRef.current) {
      try {
        nodeRef.current.port.onmessage = null;
      } catch (_) {
        /* Resource may already be closed during teardown. */
      }
    }
    try {
      nodeRef.current?.disconnect();
    } catch (_) {
      /* Resource may already be closed during teardown. */
    }
    try {
      srcRef.current?.disconnect();
    } catch (_) {
      /* Resource may already be closed during teardown. */
    }
    try {
      streamRef.current?.getTracks().forEach((t) => t.stop());
    } catch (_) {
      /* Resource may already be closed during teardown. */
    }
    try {
      ctxRef.current?.close();
    } catch (_) {
      /* Resource may already be closed during teardown. */
    }
    ctxRef.current = null;
    streamRef.current = null;
    micOpenRef.current = null;
    setMicStream(null);
    nodeRef.current = null;
    srcRef.current = null;
    followerRef.current = null;
    recognizerRef.current = null;
    finderRef.current = null;
    chainRef.current = Promise.resolve();
    backlogRef.current = { chunks: [], samples: 0, seconds: 0, peak: 0, merges: 0, notedAt: 0 };
    paceOffRef.current?.();
    paceOffRef.current = null;
    if (engine.pace) {
      engine.pace.setScoped(false);
      if (engine.pace.setAkhand) engine.pace.setAkhand(false);
    }
    // Take down our not-Gurbani slide if we put one up; never touch the user's own.
    ngTakeDown('stop');
    ngRef.current = ngFresh();
    // Take down our seeking slide if we put one up; never touch the user's own.
    if (seekingRef.current) {
      seekingRef.current = false;
      try {
        setIsMiscSlide(false);
      } catch (_) {
        // Store unavailable here; the seeking flag above already prevents leaks.
      }
    }
  }, [setIsMiscSlide]);

  useEffect(() => () => cleanup(), [cleanup]);

  // Shared mic + worklet pipeline. Resolves the AudioContext sample rate, then
  // streams raw Float32 PCM chunks to `onChunk` (awaited serially so we never run
  // two inferences on the same ONNX session concurrently). Returns the sample
  // rate so callers can build the engine session at the right input rate.
  const startAudio = useCallback(async (onChunk) => {
    const session = sessionRef.current;
    // Preserve the actual capture error; missing/busy devices are not all
    // permission denials. The caller handles it only for its current session.
    const audio = { channelCount: 1, echoCancellation: false, noiseSuppression: false };
    const wanted = micIdRef.current;
    micOpenRef.current = wanted;
    let stream;
    try {
      try {
        stream = await navigator.mediaDevices.getUserMedia({
          audio: wanted ? { ...audio, deviceId: { exact: wanted } } : audio,
        });
      } catch (e) {
        // The chosen microphone was unplugged: listen through the system default instead.
        const gone = e && (e.name === 'OverconstrainedError' || e.name === 'NotFoundError');
        if (!wanted || !gone || session !== sessionRef.current) throw e;
        micOpenRef.current = '';
        stream = await navigator.mediaDevices.getUserMedia({ audio });
      }
    } catch (e) {
      if (isMicBlocked(e) && session === sessionRef.current) setMicDenied(true);
      throw e;
    }
    setMicDenied(false);
    if (session !== sessionRef.current) {
      stream.getTracks().forEach((track) => track.stop());
      return null;
    }
    streamRef.current = stream;
    setMicStream(stream);
    audioViewRef.current = { samples: 0, published: 0, energy: 0, n: 0, peak: 0 };
    rankedViewRef.current = 0;
    setRankedView([]);
    setCurrentView(null);
    const device = stream.getAudioTracks?.()[0]?.label || 'Microphone';
    setAudioView({ seconds: 0, level: 0, rms: 0, peak: 0, device });
    volumeRef.current = { hist: [], state: 'good' };
    const ctx = new (window.AudioContext || window.webkitAudioContext)();
    ctxRef.current = ctx;
    const url = URL.createObjectURL(new Blob([WORKLET_SRC], { type: 'application/javascript' }));
    try {
      await ctx.audioWorklet.addModule(url);
    } finally {
      URL.revokeObjectURL(url);
    }
    if (session !== sessionRef.current) return null;
    const node = new AudioWorkletNode(ctx, 'voice-follow-pcm');
    chainRef.current = Promise.resolve();
    const backlog = { chunks: [], samples: 0, seconds: 0, peak: 0, merges: 0, notedAt: 0 };
    backlogRef.current = backlog;
    let draining = false;
    // Performance tier (engine/pace): the session log carries the tier the self-test chose
    // and every live step, so the fleet report shows what each computer runs at.
    const pace = engine.pace || null;
    const notePace = (fields) => {
      sessionLog.logEvent('perf_tier', fields);
      if (SHADOW_BUILD && shadowBus.active()) shadowBus.note({ type: 'perf_tier', ...fields });
    };
    if (pace) {
      notePace({ reason: 'start', ...pace.describe() });
      paceOffRef.current?.();
      paceOffRef.current = pace.onStep((ev) => {
        if (session !== sessionRef.current) return;
        notePace(ev);
      });
    }
    // Past the bound (1 s; the lowest tier halves it) every chunk still waiting goes in
    // one push (see AUDIO_BACKLOG_S).
    const backlogBoundS = () => (pace ? pace.backlogBoundS() : AUDIO_BACKLOG_S);
    // Chunks wait here until the engines are free; one loop feeds them in order. Under
    // the bound each chunk is pushed on its own, exactly as the microphone delivered it;
    // past it everything waiting goes in one push (see AUDIO_BACKLOG_S).
    const drain = async () => {
      draining = true;
      try {
        while (backlog.chunks.length && session === sessionRef.current) {
          let pcm;
          if (backlog.samples > backlogBoundS() * ctx.sampleRate) {
            const seconds = backlog.samples / ctx.sampleRate;
            pcm = new Float32Array(backlog.samples);
            let at = 0;
            backlog.chunks.forEach((c) => {
              pcm.set(c, at);
              at += c.length;
            });
            backlog.chunks = [];
            backlog.merges += 1;
            backlog.peak = Math.max(backlog.peak, seconds);
            const nowMs = Date.now();
            if (nowMs - backlog.notedAt >= AUDIO_BACKLOG_NOTE_MS) {
              backlog.notedAt = nowMs;
              const fields = {
                seconds: Math.round(seconds * 100) / 100,
                peak: Math.round(backlog.peak * 100) / 100,
                merges: backlog.merges,
              };
              sessionLog.logEvent('audio_backlog', fields);
              if (SHADOW_BUILD && shadowBus.active())
                shadowBus.note({ type: 'audio_backlog', ...fields });
            }
          } else {
            pcm = backlog.chunks.shift();
          }
          backlog.samples -= pcm.length;
          backlog.seconds = backlog.samples / ctx.sampleRate;
          try {
            // eslint-disable-next-line no-await-in-loop
            await onChunk(pcm);
          } catch (_) {
            /* one bad chunk must not stop the microphone */
          }
          // Still behind after the push: step the tier down; clear headroom: back up.
          if (pace) pace.observe(backlog.samples / ctx.sampleRate);
        }
      } finally {
        draining = false;
      }
    };
    node.port.onmessage = (ev) => {
      if (session !== sessionRef.current) return;
      const pcm = new Float32Array(ev.data);
      const capture = audioViewRef.current;
      capture.samples += pcm.length;
      const now = Date.now();
      // The volume label measures the whole 250 ms window: loudness (rms) and the peak.
      for (let i = 0; i < pcm.length; i += 1) {
        const v = pcm[i];
        capture.energy = (capture.energy || 0) + v * v;
        const a = v < 0 ? -v : v;
        if (a > (capture.peak || 0)) capture.peak = a;
      }
      capture.n = (capture.n || 0) + pcm.length;
      if (now - capture.published >= 250) {
        const rms = Math.sqrt((capture.energy || 0) / (capture.n || 1));
        const peak = capture.peak || 0;
        capture.energy = 0;
        capture.n = 0;
        capture.peak = 0;
        capture.published = now;
        // Usage log with recording off (no recorder of its own): the loudness comes from here.
        if (SHADOW_BUILD && shadowBus.active() && !shadowBus.audioOn()) shadowBus.level(rms);
        const volHist = volumeRef.current.hist;
        volHist.push(rms);
        if (volHist.length > VOL_SILENT_WINDOWS) volHist.shift();
        setAudioView({
          seconds: Math.floor(capture.samples / ctx.sampleRate),
          level: Math.min(1, rms * 8),
          rms,
          peak,
          device,
        });
      }
      backlog.chunks.push(pcm);
      backlog.samples += pcm.length;
      backlog.seconds = backlog.samples / ctx.sampleRate;
      if (!draining) chainRef.current = drain();
    };
    if (engine.newAudio) engine.newAudio();
    const src = ctx.createMediaStreamSource(stream);
    nodeRef.current = node;
    srcRef.current = src;
    src.connect(node);
    // Deliberately not connected to destination — no playback.
    return ctx.sampleRate;
  }, []);

  const stop = useCallback(() => {
    // Never move the screen on Stop: same Bani, same length, same line (see
    // pendingLengthAction). The user's own length comes back once the screen moves on.
    parkBaniLength();
    if (sessionIdRef.current) {
      sessionLog.logEvent('session_end', {
        session: sessionIdRef.current,
        seconds: Math.round((Date.now() - sessionStartRef.current) / 1000),
      });
      sessionIdRef.current = null;
    }
    recognizingRef.current = false;
    autopilotRef.current = false;
    phaseRef.current = 'searching';
    lockingRef.current = false;
    currentShabadIdRef.current = null;
    curLinesComparedRef.current = [];
    curWordsComparedRef.current = [];
    curProfileRef.current = null;
    curBaniShabadsRef.current = null;
    paathSeqRef.current = { ...PAATH_SEQ_OFF };
    seqNextRef.current = null;
    boardRef.current.reset();
    setBoard([]);
    resetShelf();
    vetoRef.current = null;
    prevShabadRef.current = null;
    returnSlotRef.current = null;
    curCursorRef.current = null;
    switchCandRef.current = null;
    backstopRef.current = null;
    bsWinsRef.current.clear();
    bsAdoptKeyRef.current = '';
    setSwitchView(null);
    cleanup();
    setStatus('stopped');
    setDetail('');
    setCands([]);
  }, [cleanup]);

  const start = useCallback(async () => {
    // Ceremonies (Anand Karaj, Antam Sanskar, …) are free-form and not supported.
    if (isCeremonyBani) {
      setStatus('error');
      setDetail("Khalis Autopilot supports Shabads and Banis — ceremonies aren't supported yet.");
      return;
    }
    const isBani = isSundarGutkaBani && !!sundarGutkaBaniId;
    if (!isBani && !activeShabadId) {
      setStatus('error');
      setDetail('Open a Shabad first, then press Start.');
      return;
    }
    // Tear down any prior session so switching content mid-listen re-attaches
    // cleanly instead of leaking a socket/mic bound to the old shabad/bani.
    cleanup();
    const session = sessionRef.current;
    setStatus('connecting');
    setDetail(isBani ? 'loading bani lines…' : 'loading shabad lines…');
    lastVerseRef.current = null;
    followingKeyRef.current = isBani ? `bani:${sundarGutkaBaniId}` : `shabad:${activeShabadId}`;
    setPos(null);

    // Resolve the displayed content's lines -> {verseId, unicode words}. Banis
    // return verse rows directly (each with .ID/.Gurmukhi); shabads come through
    // filterRequiredVerseItems. Both must be anvaad.unicode()'d before matching.
    let verses;
    try {
      if (isBani) {
        const col = BANI_LENGTH_COLS[baniLength] || BANI_LENGTH_COLS.short;
        const follow = await loadFollowRows(sundarGutkaBaniId, col);
        if (session !== sessionRef.current) return;
        const filtered = follow.map((f) => f.row);
        linesRef.current = follow.map((f) => ({
          verseId: f.row.ID,
          offScreen: f.offScreen,
          screenLine: f.screenLine,
        }));
        verses = filtered.map((r) => ({
          verseId: r.ID,
          words: tokenize(anvaad.unicode(r.Gurmukhi)),
          text: anvaad.unicode(r.Gurmukhi),
        }));
      } else {
        const rows = await banidb.loadShabad(activeShabadId);
        if (session !== sessionRef.current) return;
        const filtered = filterRequiredVerseItems(rows).filter(
          (it) => it && it.verseId != null && it.verse,
        );
        linesRef.current = filtered.map((it) => ({ verseId: it.verseId }));
        verses = filtered.map((it) => ({
          verseId: it.verseId,
          words: tokenize(anvaad.unicode(it.verse)),
        }));
      }
    } catch (e) {
      if (session !== sessionRef.current) return;
      setStatus('error');
      setDetail(`could not load ${isBani ? 'bani' : 'shabad'}: ${e?.message || e}`);
      return;
    }
    if (!verses.length) {
      setStatus('error');
      setDetail(`${isBani ? 'bani' : 'shabad'} has no lines to follow.`);
      return;
    }

    // First run only: load the ONNX session.
    // Subsequent starts are instant (cached in userData + session kept warm).
    if (!engine.isReady()) setDetail('Loading the voice model');
    try {
      await engine.ready();
    } catch (e) {
      if (session !== sessionRef.current) return;
      setStatus('error');
      setDetail(`could not prepare the recognition model: ${e?.message || e}`);
      vfError(e?.code === 'MODEL_DOWNLOAD' ? 'model_download_failed' : 'model_load_failed');
      noteModelProblem(e);
      return;
    }
    if (session !== sessionRef.current) return;

    // Wire the mic; each PCM chunk is pushed into the follower (serialized).
    let sampleRate;
    try {
      sampleRate = await startAudio(async (pcm) => {
        const f = followerRef.current;
        if (!f) return;
        const out = await f.push(pcm);
        // A stop or content change can replace the follower during inference.
        if (!out || followerRef.current !== f) return;
        // A followed row that is not on screen (see loadFollowRows): hold the line.
        if (typeof out.lineIndex === 'number' && linesRef.current[out.lineIndex]?.offScreen) return;
        setPos({
          lineIndex: out.lineIndex,
          wordIndex: out.wordIndex,
          confidence: out.confidence,
          shabadId: currentShabadIdRef.current,
        });
        if (typeof out.lineIndex === 'number') {
          const line = linesRef.current[out.lineIndex];
          if (line && line.verseId != null && line.verseId !== lastVerseRef.current) {
            lastVerseRef.current = line.verseId;
            setActiveVerseId(line.verseId);
            setLineNumber((line.screenLine ?? out.lineIndex) + 1);
          }
        }
      });
    } catch (e) {
      if (session !== sessionRef.current) return;
      setStatus('error');
      setDetail(e?.message || 'audio setup failed');
      vfError(isMicBlocked(e) ? 'mic_blocked' : 'mic_failed');
      cleanup();
      return;
    }

    if (session !== sessionRef.current) return;
    try {
      // Paath (a Bani) uses the position follower; Shabads (kirtan) the line follower.
      const follower = isBani
        ? await engine.createPaathFollower(verses, {
            inputSr: sampleRate,
            baniId: sundarGutkaBaniId,
            ...(SUNG_SKIP_DWELL > 0 ? { sungSkipDwell: SUNG_SKIP_DWELL } : {}),
          })
        : await engine.createFollower(verses, { inputSr: sampleRate, newSession: true });
      if (session !== sessionRef.current) return;
      if (isBani) paathVoiceRef.current.opened();
      followerRef.current = follower;
    } catch (e) {
      if (session !== sessionRef.current) return;
      setStatus('error');
      setDetail(`engine init failed: ${e?.message || e}`);
      vfError('engine_init_failed');
      cleanup();
      return;
    }
    setStatus('listening');
    setDetail(`${verses.length} lines · ${MODES[mode].label}`);
  }, [
    activeShabadId,
    isSundarGutkaBani,
    isCeremonyBani,
    sundarGutkaBaniId,
    baniLength,
    mode,
    cleanup,
    startAudio,
    setActiveVerseId,
    setLineNumber,
  ]);

  // -- Blind auto-detect: identify the shabad from audio, then follow it --------

  // A confident, stable candidate emerged. Open that shabad in the app and hand
  // off to the normal follower (the re-attach effect below starts it once
  // activeShabadId updates).
  const lockOnto = useCallback(
    (cand) => {
      recognizingRef.current = false;
      cleanup();
      followingKeyRef.current = null;
      lastVerseRef.current = null;
      setPos(null);
      setCands([]);
      setStatus('connecting');
      setDetail('Found it');
      openShabadRef.current(cand.shabadId, cand.verseId, cand.verse);
    },
    [cleanup],
  );

  // -- Autopilot: hands-free detect -> follow -> auto-switch, one session -------

  // Drop back to detecting (the current shabad stopped matching, or we're just
  // starting). Keeps whatever is on screen; spins up a FRESH recognizer so the
  // previous shabad's audio tail can't bias the next identification.
  const enterSearching = useCallback(async () => {
    phaseRef.current = 'searching';
    followerRef.current = null;
    curLinesComparedRef.current = [];
    curWordsComparedRef.current = [];
    curProfileRef.current = null;
    curBaniShabadsRef.current = null;
    paathSeqRef.current = { ...PAATH_SEQ_OFF };
    seqNextRef.current = null;
    boardRef.current.reset();
    setBoard([]);
    resetShelf();
    vetoRef.current = null;
    prevShabadRef.current = null;
    returnSlotRef.current = null;
    curCursorRef.current = null;
    switchCandRef.current = null;
    backstopRef.current = null;
    bsWinsRef.current.clear();
    bsAdoptKeyRef.current = '';
    setSwitchView(null);
    contextEvidenceRef.current = null;
    detectVotesRef.current = new Map();
    detectRowsRef.current = new Map();
    detectStableRef.current = { id: null, count: 0 };
    emptyStreakRef.current = 0;
    setCands([]);
    setPos(null);
    setStatus('detecting');
    setDetail('Listening for the next Shabad');
    try {
      if (sampleRateRef.current) {
        const session = sessionRef.current;
        const rec = await engine.createRecognizer({
          inputSr: sampleRateRef.current,
          windowS: AP_SEARCH_WIN_S, // searching: full context, like standalone detect
          hopS: AP_REC_HOP_S,
        });
        if (session === sessionRef.current) recognizerRef.current = rec; // not after a Stop
      }
    } catch (_) {
      /* keep the existing recognizer if a fresh one can't be built */
    }
  }, []);

  ngEnterSearchingRef.current = enterSearching;

  // Load a shabad's verses (tokenized, for a Follower) and its lines for comparing
  // (for acoustic scoring). Throws if it can't be loaded / has no usable lines.
  const getBaniIndex = useCallback(() => {
    const col = BANI_LENGTH_COLS[userLength()] || BANI_LENGTH_COLS.short;
    if (!baniIndexRef.current || baniIndexRef.current.col !== col) {
      // Banis followed at a longer length than the user's (Rehras, Aarti, Sohila) take their shabad
      // list from that length, so sequence and copy rules see every piece they can follow.
      const longer = Object.keys(BANI_MIN_LENGTH)
        .map(Number)
        .map((b) => [b, BANI_LENGTH_COLS[baniLengthFor(b, userLength())]])
        .filter(([, c]) => c !== col);
      const extraCols = [...new Set(longer.map(([, c]) => c))];
      const promise = Promise.all([
        banidb.loadBaniIndex(col),
        ...extraCols.map((c) => banidb.loadBaniIndex(c)),
      ]).then(([banis, ...extra]) => {
        // The user-length list of each raised Bani, kept for the reading rule (see
        // readRuleMayOpen in baniLength.js).
        const userShabads = {};
        longer.forEach(([b]) => {
          userShabads[b] = new Set(banis[b] || []);
        });
        longer.forEach(([b, c]) => {
          const got = extra[extraCols.indexOf(c)];
          // eslint-disable-next-line no-param-reassign
          if (got && got[b]) banis[b] = got[b];
        });
        const byShabad = new Map();
        Object.keys(banis).forEach((b) =>
          banis[b].forEach((sid, order) => {
            const list = byShabad.get(sid) || [];
            list.push({ bani: Number(b), pos: order });
            byShabad.set(sid, list);
          }),
        );
        const built = { banis, byShabad, userShabads };
        baniIndexReadyRef.current = built;
        return built;
      });
      promise.catch(() => {
        if (baniIndexRef.current && baniIndexRef.current.promise === promise) {
          baniIndexRef.current = null;
        }
      });
      baniIndexRef.current = { col, promise };
    }
    return baniIndexRef.current.promise;
  }, []);

  // Same shape as a shabad profile, over every line of the Bani (the same rows
  // and length setting Sundar Gutka shows), plus the shabads the Bani contains.
  // verseId -> paath Bani for lines only a paath contains (see PAATH_BANIS).
  const paathLinesRef = useRef(null);
  const getPaathLines = useCallback(() => {
    const col = BANI_LENGTH_COLS[userLength()] || BANI_LENGTH_COLS.short;
    if (!paathLinesRef.current || paathLinesRef.current.col !== col) {
      const verseIds = (rows) =>
        (rows || []).filter((r) => r && r.Verse && r.Verse.ID != null).map((r) => r.Verse.ID);
      const promise = Promise.all([
        Promise.all(PAATH_BANIS.map((b) => banidb.loadBani(b, col))),
        Promise.all(NOT_PAATH_BANIS.map((b) => banidb.loadBani(b, col))),
        Promise.all(AARTI_SHARED_BANIS.map((b) => banidb.loadBani(b, col))),
      ]).then(([paath, notPaath, aartiShared]) => {
        const blocked = new Set();
        notPaath.forEach((rows) => verseIds(rows).forEach((v) => blocked.add(v)));
        const aartiBlocked = new Set();
        aartiShared.forEach((rows) => verseIds(rows).forEach((v) => aartiBlocked.add(v)));
        const families = new Map();
        const lines = new Map();
        paath.forEach((rows, k) => {
          const bani = PAATH_BANIS[k];
          verseIds(rows).forEach((v) => {
            const fams = families.get(v) || new Set();
            fams.add(PAATH_FAMILY[bani]);
            families.set(v, fams);
            if (!lines.has(v)) lines.set(v, bani); // first in preference order
          });
        });
        // Headers and lines shared by two different paaths decide nothing.
        families.forEach((fams, v) => {
          if (fams.size > 1 || blocked.has(v)) lines.delete(v);
          else if (lines.get(v) === AARTI_BANI && aartiBlocked.has(v)) lines.delete(v);
        });
        PAATH_SKIP_VERSES.forEach((v) => lines.delete(v));
        return lines;
      });
      promise.catch(() => {
        if (paathLinesRef.current && paathLinesRef.current.promise === promise) {
          paathLinesRef.current = null;
        }
      });
      paathLinesRef.current = { col, promise };
    }
    return paathLinesRef.current.promise;
  }, []);

  const loadBaniProfile = useCallback(async (baniId) => {
    const col = BANI_LENGTH_COLS[baniLengthFor(baniId, userLength())] || BANI_LENGTH_COLS.short;
    const follow = await loadFollowRows(baniId, col);
    const filtered = follow.map((f) => f.row);
    // Rows followed but not shown (indexes; none except the extra-long Rehras), and each
    // row's line number on screen.
    const offScreen = new Set(follow.flatMap((f, k) => (f.offScreen ? [k] : [])));
    const screenLines = follow.map((f) => f.screenLine);
    const verses = filtered.map((r) => ({
      verseId: r.ID,
      words: tokenize(anvaad.unicode(r.Gurmukhi)),
      text: anvaad.unicode(r.Gurmukhi),
    }));
    const displayLines = filtered.map((r) => readPangti(r.Gurmukhi));
    // each pangti as BaniDB gives it, read in place when matching (nothing removed from it)
    const linesCompared = displayLines.map((t) => new Compared(t));
    const rawLines = filtered.map((r) => r.Gurmukhi);
    // Every length's shabads belong to the Bani being followed: a reader of the
    // long Rehras reads shabads the short one lacks, and those must hold the
    // Bani on screen rather than pull the app out of it to a separate shabad.
    const shabadIds = new Set();
    const all = await Promise.all(
      BANI_LENGTH_ALL.map((c) => banidb.loadBaniIndex(c).catch(() => ({}))),
    );
    all.forEach((idx) => ((idx && idx[baniId]) || []).forEach((sid) => shabadIds.add(sid)));
    return { verses, linesCompared, displayLines, rawLines, shabadIds, offScreen, screenLines };
  }, []);

  const loadShabadProfile = useCallback(async (shabadId) => {
    const rows = await banidb.loadShabad(shabadId);
    const filtered = filterRequiredVerseItems(rows).filter(
      (it) => it && it.verseId != null && it.verse,
    );
    const verses = filtered.map((it) => ({
      verseId: it.verseId,
      words: tokenize(anvaad.unicode(it.verse)),
    }));
    // Preserve the exact BaniDB text for display, separately from tokenized
    // alignment words (which omit punctuation and verse numbers).
    const displayLines = filtered.map((it) => readPangti(it.verse));
    // each pangti as BaniDB gives it, read in place when matching (nothing removed from it)
    const linesCompared = displayLines.map((t) => new Compared(t));
    const rawLines = filtered.map((it) => it.verse);
    return { verses, linesCompared, displayLines, rawLines };
  }, []);

  // Akhand Paath reading window: Shabad `shabadId` and the next PAATH_SEQ_AHEAD of Sri Guru
  // Granth Sahib Ji (consecutive ids, as STTM's own next-Shabad arrow), as one paath follower
  // profile. verseShabad = the Shabad of each verse, screenLines = each row's line in its
  // own Shabad, shabadIds = the window (kept from the switch judge as a Bani's Shabads are).
  const loadWindowProfile = useCallback(
    async (shabadId, back = 0) => {
      // banidb.loadShabad never answers for an id that does not exist: give it a moment.
      const rowsOf = (sid) =>
        Promise.race([
          banidb.loadShabad(sid),
          new Promise((resolve) => {
            setTimeout(() => resolve(null), 4000);
          }),
        ]).catch(() => null);
      const sourceOf = (rows) => {
        try {
          return rows && rows[0] && rows[0].Source ? rows[0].Source.SourceID : null;
        } catch (_) {
          return null;
        }
      };
      // The window never leaves Sri Guru Granth Sahib Ji (the id after its last Shabad is
      // another source). `back` Shabads before this one ride along (just left: their last
      // pangti may still be heard), followed but never shown.
      const source = sourceOf(await rowsOf(shabadId));
      const parts = [];
      for (let k = -back; k <= PAATH_SEQ_AHEAD; k += 1) {
        const sid = shabadId + k;
        let p = null;
        try {
          // eslint-disable-next-line no-await-in-loop
          const rows = await rowsOf(sid);
          const src = sourceOf(rows);
          // eslint-disable-next-line no-await-in-loop
          if (rows && (src == null || src === source)) p = await loadShabadProfile(sid);
        } catch (_) {
          p = null;
        }
        if (!p || !p.verses.length) {
          if (k === 0) throw new Error(`shabad ${sid} not found`);
          if (k > 0) break; // the end of Sri Guru Granth Sahib Ji: follow what there is
        } else parts.push({ sid, p });
      }
      const verseShabad = new Map();
      const shabadIds = new Set();
      const screenLines = [];
      parts.forEach(({ sid, p }) => {
        shabadIds.add(sid);
        p.verses.forEach((v, i) => {
          verseShabad.set(v.verseId, sid);
          screenLines.push(i);
        });
      });
      const cat = (key) => parts.flatMap(({ p }) => p[key]);
      const rawLines = cat('rawLines');
      return {
        // the paath follower aligns letters: each row's text as BaniDB writes it
        verses: cat('verses').map((v, i) => ({ ...v, text: anvaad.unicode(rawLines[i] || '') })),
        linesCompared: cat('linesCompared'),
        displayLines: cat('displayLines'),
        rawLines,
        shabadIds,
        verseShabad,
        screenLines,
        window: shabadId,
      };
    },
    [loadShabadProfile],
  );

  // DUP_AWARE_LOCK: whether two shabads are one Gurbani text stored twice (cached).
  const isSameGurbani = useCallback(
    (a, b) => {
      if (a === b) return Promise.resolve(false);
      const key = a < b ? `${a}:${b}` : `${b}:${a}`;
      const cache = sameGurbaniRef.current;
      if (!cache.has(key)) {
        cache.set(
          key,
          Promise.all([loadShabadProfile(a), loadShabadProfile(b)])
            .then(([pa, pb]) => sameGurbani(pa.displayLines, pb.displayLines))
            .catch(() => false),
        );
      }
      return cache.get(key);
    },
    [loadShabadProfile],
  );

  // Synchronous view of isSameGurbani for the switch judge: false until known. The first
  // time a pair meets, the check starts in the background; a switch needs several wins
  // over a second or more, so the answer is in by the time it matters.
  const sameKnownRef = useRef(new Map());
  const knownSame = (a, b) => {
    if (typeof a !== 'number' || typeof b !== 'number' || a === b) return false;
    const key = a < b ? `${a}:${b}` : `${b}:${a}`;
    const known = sameKnownRef.current;
    if (known.has(key)) return known.get(key);
    known.set(key, false);
    isSameGurbani(a, b)
      .then((same) => known.set(key, same))
      .catch(() => {});
    return false;
  };

  // Drop search leaders that are a copy of a higher-ranked leader, keeping n.
  const distinctLeaders = useCallback(
    async (list, n) => {
      if (!list || list.length < 2) return list;
      const copies = await Promise.all(
        list.map((c, i) =>
          Promise.all(list.slice(0, i).map((o) => isSameGurbani(o.shabadId, c.shabadId))).then(
            (r) => r.some(Boolean),
          ),
        ),
      );
      return list.filter((c, i) => !copies[i]).slice(0, n);
    },
    [isSameGurbani],
  );

  // Identical copies of a shabad inside the PAATH_READ_BANIS it is not in itself, as
  // Map bani -> copy shabadId (Gagan mai thaal is stored once in Sohila, once in Aarti).
  // A lock picks whichever copy ranks first, so both paath rules must see the others.
  const paathCopiesRef = useRef(new Map());
  const paathCopies = useCallback(
    (sid, index) => {
      if (!paathCopiesRef.current.has(sid)) {
        const own = new Set((index.byShabad.get(sid) || []).map((x) => x.bani));
        const jobs = [];
        PAATH_READ_BANIS.forEach((b) => {
          if (own.has(b)) return;
          (index.banis[b] || []).forEach((s2) => {
            if (s2 !== sid)
              jobs.push(isSameGurbani(sid, s2).then((same) => (same ? [b, s2] : null)));
          });
        });
        paathCopiesRef.current.set(
          sid,
          Promise.all(jobs).then((r) => new Map(r.filter(Boolean))),
        );
      }
      return paathCopiesRef.current.get(sid);
    },
    [isSameGurbani],
  );

  // The warm per-window index (usually ready long before Start). A build that failed
  // during this run is retried a minute later; a new Start retries it at once.
  const ensureFlIndex = useCallback(() => {
    const warm = warmIndex.get();
    if (warm) return Promise.resolve(warm);
    const failedAt = warmIndex.failedAt();
    if (failedAt > runStartedAtRef.current && Date.now() - failedAt < 60000) {
      return Promise.resolve(null);
    }
    return warmIndex.ensure();
  }, []);

  const searchCanonicalText = useCallback(
    async (text, cap, signal) => {
      const client = await ensureFlIndex();
      if (!client || signal.aborted) return null;
      try {
        const noteTop = (list) => {
          if (YOUNG_VOTE_S > 0) {
            const yv = youngVoteRef.current;
            const curY = currentShabadIdRef.current;
            if (curY == null || baniIdOf(curY) != null) {
              yv.cur = null;
              yv.win = [];
            } else {
              if (yv.cur !== curY) {
                yv.cur = curY;
                yv.win = [];
              }
              const nowY = Date.now();
              const topY = list && list[0];
              if (!(YOUNG_VOTE_SKIP_SIMRAN > 0 && simranHeard(ngRef.current.simran, nowY)))
                yv.win.push({
                  t: nowY,
                  id: topY ? topY.shabadId : null,
                  s: topY ? topY.score : 0,
                  curIn: !!(list && list.some((c) => c.shabadId === curY)),
                });
              while (yv.win.length && nowY - yv.win[0].t > YOUNG_VOTE_WINDOW_S * 1000)
                yv.win.shift();
            }
          }
          if (STALE_HOLD_ASA_VOTE > 0) {
            const win = asaVoteRef.current;
            const nowV = Date.now();
            if (baniIdOf(currentShabadIdRef.current) !== SWITCH_SPAN_ASA_BANI) win.length = 0;
            else {
              const topV = list && list[0];
              win.push({ t: nowV, id: topV ? topV.shabadId : null });
              while (win.length && nowV - win[0].t > STALE_HOLD_ASA_VOTE_WINDOW_S * 1000)
                win.shift();
            }
          }
          if (!(BANI_LEAVE_BANI > 0)) return;
          const st = baniLeaveRef.current;
          const b = baniIdOf(currentShabadIdRef.current);
          if (b !== BANI_LEAVE_BANI) {
            st.bani = null;
            st.win = [];
            st.fire = null;
            return;
          }
          if (st.bani !== b) {
            st.bani = b;
            st.win = [];
            st.fire = null;
          }
          const now = Date.now();
          const top = list && list[0];
          st.win.push({ t: now, id: top ? top.shabadId : null, s: top ? top.score : 0 });
          while (st.win.length && now - st.win[0].t > BANI_LEAVE_WINDOW_S * 1000) st.win.shift();
          if (!top || top.score < BANI_LEAVE_MIN) return;
          if (curBaniShabadsRef.current && curBaniShabadsRef.current.has(top.shabadId)) return;
          const hits = st.win.filter((x) => x.id === top.shabadId && x.s >= BANI_LEAVE_MIN);
          if (
            hits.length >= BANI_LEAVE_HITS &&
            now - hits[0].t >= BANI_LEAVE_SPAN_S * 1000 &&
            hits.length / st.win.length >= BANI_LEAVE_SHARE
          ) {
            st.fire = { shabadId: top.shabadId, verseId: top.verseId };
          }
        };
        const whole = await client.search(text, cap, { signal });
        noteTop(whole);
        // TEXT_TAIL_WORDS: a long window of short lines (Jaap) dilutes the whole-window score;
        // also match its last words and keep each line's better score.
        const words = String(text).trim().split(/\s+/);
        if (!(TEXT_TAIL_WORDS > 0) || words.length <= TEXT_TAIL_WORDS || signal.aborted)
          return whole;
        const tail = await client.search(words.slice(-TEXT_TAIL_WORDS).join(' '), cap, { signal });
        noteTop(tail);
        const best = new Map();
        [...(whole || []), ...(tail || [])].forEach((c) => {
          const k = `${c.shabadId}:${c.verseId}`;
          if (!best.has(k) || c.score > best.get(k).score) best.set(k, c);
        });
        return [...best.values()].sort((a, b) => b.score - a.score).slice(0, cap);
      } catch (error) {
        if (error.name !== 'AbortError') {
          // A dead worker (timeout, crash) is let go so the next call rebuilds; a ready one
          // only skipped this search (queue full, e.g. many decodes released at once).
          if (!warmIndex.searchFailed(client)) return null;
          vfError('retrieval_search_failed');
          diag(`vf retrieval search failed: ${error.message}`);
          if (SHADOW_BUILD && shadowBus.active()) {
            shadowBus.note({ type: 'vf_retrieval_failed', stage: 'search', error: error.message });
          }
        }
        return null;
      }
    },
    [ensureFlIndex],
  );

  // Build the index as soon as the window is up and the database is there (long before the
  // first Start), rebuild it after a database update, release it when the window goes.
  useEffect(() => {
    if (!ipcRenderer || !ipcRenderer.invoke || typeof window === 'undefined') return undefined;
    let timer = null;
    const warm = () => {
      if (databaseFilesPresent()) warmIndex.ensure();
    };
    const onDatabase = () => {
      warmIndex.reset();
      clearTimeout(timer);
      timer = setTimeout(warm, 1000);
    };
    const onUnload = () => warmIndex.reset();
    timer = setTimeout(warm, WARM_INDEX_DELAY_MS);
    window.addEventListener('sttm-database-updated', onDatabase);
    window.addEventListener('beforeunload', onUnload);
    return () => {
      clearTimeout(timer);
      window.removeEventListener('sttm-database-updated', onDatabase);
      window.removeEventListener('beforeunload', onUnload);
    };
  }, []);

  // A confident, stable shabad emerged — either the FIRST one (initial lock) or a
  // DIFFERENT one that has WON the acoustic switch test while following. Build a
  // follower for it, project it (unless it's the one already up), and (keep)
  // following — all without tearing down the single continuous mic session.
  // Re-entrancy-guarded so overlapping detections can't double-commit.
  const autopilotLock = useCallback(
    async (cand, opts = {}) => {
      if (!cand || !cand.verse) return;
      if (lockingRef.current) return; // a lock/switch is already committing
      winHistRef.current = new Map();
      spanRef.current = new Map();
      evidRef.current = new Map();
      textLockRef.current = [];
      // Ardas recognised, or its hold still on: Autopilot keeps the
      // Waheguru slide and chooses nothing else. The sevadaar's own picks always go through.
      if (!opts.manual && ngGateLock(cand, opts)) return;
      // Bench trace only (no behaviour): the route behind this lock/switch, when the replay driver records it.
      // eslint-disable-next-line no-undef
      if (typeof __recordRoute === 'function')
        __recordRoute({
          route: opts.manual ? 'manual' : lockRouteRef.current,
          shabadId: cand.shabadId,
          verseId: cand.verseId,
          from: currentShabadIdRef.current ?? null,
        });
      lockRouteRef.current = 'other';
      // The sevadaar picked a Shabad themself: the hold is over, their choice stands.
      if (opts.manual && ngRef.current.hold) ngTakeDown('sevadaar');
      lockingRef.current = true;
      const session = sessionRef.current;
      // On a switch we already have a working follower; a transient failure below
      // must NOT drop it, so remember whether this is the first lock or a switch.
      const isSwitch = !!followerRef.current;
      const fromId = currentShabadIdRef.current;
      const baniId = baniIdOf(cand.shabadId);
      try {
        setStatus('connecting');
        setDetail(isSwitch ? 'switching to the new shabad…' : 'Found it');

        let profile;
        // Akhand Paath: any lock that is not the reading window itself (a judge switch, a
        // tap, a Bani) ends Akhand Paath following.
        const seqWindow = !!opts.window && baniId == null && typeof cand.shabadId === 'number';
        if (paathSeqRef.current.on && !seqWindow) {
          paathSeqRef.current = { ...PAATH_SEQ_OFF };
          seqNextRef.current = null;
        }
        try {
          if (baniId != null) profile = await loadBaniProfile(baniId);
          else if (seqWindow) profile = await loadWindowProfile(cand.shabadId);
          else profile = await loadShabadProfile(cand.shabadId);
        } catch (e) {
          if (session !== sessionRef.current) return;
          setDetail(`could not load shabad: ${e?.message || e}`);
          if (!isSwitch) await enterSearching();
          return;
        }
        if (session !== sessionRef.current || !autopilotRef.current) return;
        if (!profile.verses.length) {
          if (!isSwitch) await enterSearching();
          return;
        }

        let follower;
        try {
          // Paath (a Bani) uses the position follower; Shabads (kirtan) the line follower.
          if (seqWindow) {
            // Akhand Paath: the position follower over the reading window, from the line
            // being read, on the Akhand Paath listening schedule; it carries on with the audio the
            // follower before it already holds (no second of listening lost).
            const at = profile.verses.findIndex((v) => v.verseId === cand.verseId);
            follower = await engine.createPaathFollower(profile.verses, {
              inputSr: sampleRateRef.current,
              startLine: at,
              startAt: true,
              // The paath follower at its usual step and dwells until the reading crosses into
              // a next Shabad (then seqCrossRef's follower listens on the Akhand schedule).
              akhand: true,
            });
            if (followerRef.current && at >= 0) follower.adopt(followerRef.current, at);
          } else
            follower =
              baniId != null
                ? await engine.createPaathFollower(profile.verses, {
                    inputSr: sampleRateRef.current,
                    baniId,
                    ...(SUNG_SKIP_DWELL > 0 ? { sungSkipDwell: SUNG_SKIP_DWELL } : {}),
                    startLine: profile.verses.findIndex((v) => v.verseId === cand.verseId),
                    // A Bani opened from the Shabad line just locked starts there (opts.startAt:
                    // the paath-line and two-shabads-in-order rules).
                    startAt: !!opts.startAt,
                  })
                : await engine.createFollower(profile.verses, {
                    inputSr: sampleRateRef.current,
                  });
        } catch (e) {
          if (session !== sessionRef.current) return;
          setDetail(`engine init failed: ${e?.message || e}`);
          vfError('engine_init_failed');
          if (!isSwitch) await enterSearching();
          return;
        }
        // A restart makes autopilot true again, so check the session as well.
        if (!autopilotRef.current || session !== sessionRef.current) return;

        // Commit the new shabad. The return slot is read BEFORE it is overwritten
        // below, so the session log can tell a return from a fresh switch.
        const prevBefore = prevShabadRef.current;
        phaseRef.current = 'following';
        lastVerseRef.current = null;
        if (baniId != null) paathVoiceRef.current.opened();
        followerRef.current = follower;
        // The panel shows the new Shabad's standing at once (a lock is strong evidence);
        // the first following decode replaces this a moment later.
        boardRef.current.follow({ now: Date.now(), cur: cand.shabadId, sCur: 0.5, cands: [] });
        setBoard(boardRef.current.snapshot());
        if (
          isSwitch &&
          !opts.promote &&
          currentShabadIdRef.current != null &&
          currentShabadIdRef.current !== cand.shabadId
        ) {
          prevShabadRef.current = {
            id: currentShabadIdRef.current,
            profile: curProfileRef.current,
            leftAt: Date.now(),
          };
        } else if (!isSwitch || opts.promote) prevShabadRef.current = null;
        curBaniShabadsRef.current = baniId != null || seqWindow ? profile.shabadIds : null;
        if (seqWindow) {
          paathSeqRef.current = { ...PAATH_SEQ_OFF, on: true, cross: { sid: null, n: 0 } };
          seqNextRef.current = null;
        }
        curCursorPrevRef.current = null;
        returnSlotRef.current = null;
        curProfileRef.current = profile;
        curLinesComparedRef.current = profile.linesCompared;
        curWordsComparedRef.current = profile.verses.map((v) =>
          (v.words || []).map((w) => new Compared(w)).filter((w) => w.length),
        );
        setCurrentView({ id: cand.shabadId, line: readPangti(cand.verse) });
        lockedVerseRef.current = { verseId: cand.verseId, verse: cand.verse };
        curCursorRef.current = null; // new shabad — cursor unknown until the follower reports
        // Seed the panel's position at the verse we locked on. Without this the
        // stale fix from the previous shabad (or line 1) shows for a beat until
        // the new follower reports, which reads as a jump to the wrong pangti.
        {
          const at = profile.verses.findIndex((v) => v.verseId === cand.verseId);
          setPos({
            lineIndex: at >= 0 ? at : null,
            wordIndex: 0,
            confidence: 0,
            shabadId: cand.shabadId,
          });
        }
        setSwitchView(null);
        switchCandRef.current = null; // clear any in-flight switch evaluation
        vetoRef.current = null;
        {
          const from = currentShabadIdRef.current;
          if (opts.manual && from != null && from !== cand.shabadId) {
            // The sevadaar said "not that one": no return slot back to it, and it
            // cannot win a switch for a while. Any OTHER shabad still can.
            prevShabadRef.current = null;
            vetoRef.current = { id: from, until: Date.now() + TAP_VETO_S * 1000 };
          }
          let kind = 'lock';
          if (seqWindow) kind = 'paath_seq';
          else if (opts.promote) kind = 'bani_follow';
          else if (opts.manual) kind = 'override';
          else if (isSwitch && prevBefore && prevBefore.id === cand.shabadId) kind = 'return';
          else if (isSwitch) kind = 'switch';
          if (!shadowing()) vfRunLock(cand.shabadId, kind);
          const now = Date.now();
          const sinceLastAuto = lastAutoDecisionRef.current
            ? Math.round((now - lastAutoDecisionRef.current) / 1000)
            : null;
          sessionLog.logEvent(kind, {
            session: sessionIdRef.current,
            from,
            to: cand.shabadId,
            verseId: cand.verseId,
            sinceLastAuto,
            sinceStart: Math.round((now - sessionStartRef.current) / 1000),
          });
          if (!opts.manual) lastAutoDecisionRef.current = now;
          if (opts.manual && saveAudioRef.current && ringRef.current) {
            const saved = sessionLog.saveCorrection(
              ringRef.current.snapshot(),
              ringRef.current.sampleRate,
              {
                session: sessionIdRef.current,
                from,
                to: cand.shabadId,
                verseId: cand.verseId,
                sinceLastAuto,
              },
            );
            if (saved)
              sessionLog.logEvent('correction_saved', {
                session: sessionIdRef.current,
                to: cand.shabadId,
              });
          }
        }
        backstopRef.current = null;
        bsWinsRef.current.clear();
        bsAdoptKeyRef.current = '';
        if (cand.shabadId !== currentShabadIdRef.current) {
          if (typeof currentShabadIdRef.current === 'number')
            leftAtRef.current.set(currentShabadIdRef.current, Date.now());
          currentShabadIdRef.current = cand.shabadId;
          curSinceRef.current = Date.now();
          if (typeof cand.shabadId === 'number') {
            recentShabadsRef.current = [
              ...recentShabadsRef.current.filter((x) => x !== cand.shabadId),
              cand.shabadId,
            ].slice(-RECENT_SHABADS);
          }
          // A visible run takes over a length an earlier Stop left raised on screen.
          if (!shadowing() && pendingLengthRef.current) {
            if (!lengthOverrideRef.current)
              lengthOverrideRef.current = { ...pendingLengthRef.current, real: true };
            setPendingLength(null);
          }
          const wantLength = baniId != null ? baniLengthFor(baniId, userLength()) : null;
          if (wantLength && wantLength !== baniLengthRef.current) {
            if (!lengthOverrideRef.current) lengthOverrideRef.current = { prev: userLength() };
            Object.assign(lengthOverrideRef.current, {
              to: wantLength,
              baniId,
              real: !shadowing(),
            });
            setBaniLengthRef.current(wantLength);
          } else if (!wantLength || wantLength === userLength()) {
            restoreBaniLength();
          } else if (lengthOverrideRef.current) {
            lengthOverrideRef.current.baniId = baniId;
          }
          if (baniId != null) {
            // Same actions the Sundar Gutka screen uses to open a Bani, plus the
            // pane (at the recited line, so it does not restart at the top).
            // A line position left from the Shabad or Bani followed before is not this Bani's: the screen would
            // put the new Bani at that line (its first line after a Shabad followed at line 1) until the next
            // pangti. Cleared here; the follower sets this Bani's own line as it moves.
            setLineNumber(null);
            updatePaneRef.current('bani', baniId, cand.verseId);
            setIsCeremonyBani(false);
            setSingleDisplayActiveTab('shabad');
            setIsSundarGutkaBani(true);
            setSundarGutkaBaniId(baniId);
            if (cand.verseId != null) setActiveVerseId(cand.verseId);
          } else {
            openShabadRef.current(cand.shabadId, cand.verseId, cand.verse);
          }
        }
        // A lock: take down our not-Gurbani slide if up (a lock to the same Shabad or a Bani
        // open does not dismiss misc slides on its own) and start its clocks again.
        const simranSkip = skipAtLock(
          ngRef.current.simran,
          Date.now(),
          ngRef.current.simranSkip, // before the take-down: that one is the lock's, not the sevadaar's
          !!opts.manual,
        );
        ngTakeDown('lock');
        const kept = spokenAtLock(ngRef.current, Date.now(), {
          manual: !!opts.manual,
          same: cand.shabadId === fromId || !!opts.promote, // promoted: the Bani that Shabad is of
        });
        ngRef.current = {
          ...ngFresh(),
          lastFit: Date.now(),
          lastSung: Date.now(),
          lastProgress: Date.now(),
          gurbaniLevel: ngRef.current.gurbaniLevel,
          levels: ngRef.current.levels,
          // A Shabad found during a Simran: the Simran goes on being heard, the slide stays down (until
          // the Shabad has not been sung for ngSimranWait, if it has no ਵਾਹਿਗੁਰੂ pangti). A Shabad the
          // sevadaar picked is not covered before this Simran is over.
          simran: ngRef.current.simran,
          simranSkip,
          names: ngRef.current.names,
          // Taken down by the sevadaar, or a Shabad they picked: not again before these names are over.
          guruSkip:
            (!!opts.manual || ngRef.current.guruSkip) &&
            !namesOver(ngRef.current.names, Date.now()),
          chosenAt: opts.manual ? Date.now() : 0,
          ...kept, // the katha going on, and what the sevadaar chose in it
          fatehDone: ngRef.current.simran.fatehAt, // a Fateh before the lock is not over this Shabad
          floor: ngRef.current.floor, // the room's background noise is not undone by a lock
          floorNow: ngRef.current.floorNow,
          sm: ngRef.current.sm, // what was heard (speech or singing) is not undone by a lock
          ret: ngRef.current.ret,
          texts: ngRef.current.texts,
          retAt: ngRef.current.retAt,
          ...keptByLock(ngRef.current, !!opts.manual), // the hold just ended, and the Ardas going on
        };
        // A commit resolves the uncertainty: take down our seeking slide if up
        // (opening the shabad already dismisses misc slides; this covers the
        // keep-follower transient-failure path too).
        if (seekingRef.current) {
          seekingRef.current = false;
          sessionLog.logEvent('seeking', {
            session: sessionIdRef.current,
            visible: false,
            to: cand.shabadId,
          });
          try {
            setIsMiscSlide(false);
          } catch (_) {
            // Store unavailable here; the seeking flag above already prevents leaks.
          }
        }
        // Fresh vote slate so the shabad we just committed to can't immediately
        // re-trigger a switch, and so evidence for the next one starts clean.
        contextEvidenceRef.current = null;
        detectVotesRef.current = new Map();
        detectRowsRef.current = new Map();
        detectStableRef.current = { id: null, count: 0 };
        emptyStreakRef.current = 0;
        // Also give the recognizer a clean buffer: its window still holds up to
        // ~10s of the PREVIOUS shabad's audio, which would otherwise keep matching
        // the old shabad and could flip us straight back. A fresh session starts
        // identification from now. (Cheap — shares the already-loaded session.)
        try {
          // (Akhand Paath: the window opens on the Shabad already followed; nothing to clear.)
          if (sampleRateRef.current && !seqWindow) {
            const recognizer = await engine.createRecognizer({
              inputSr: sampleRateRef.current,
              windowS: AP_FOLLOW_WIN_S, // now following: short window = fast next switch
              hopS: AP_REC_HOP_S,
            });
            if (session !== sessionRef.current) return;
            recognizerRef.current = recognizer;
          }
        } catch (_) {
          /* keep the existing recognizer if a fresh one can't be built */
        }
        if (session !== sessionRef.current) return;
        setCands([]);
        setStatus('listening');
        setDetail('Following');
      } finally {
        if (session === sessionRef.current) lockingRef.current = false;
      }
      // A line only a paath contains: open that Bani straight away.
      if (
        !opts.promote &&
        !opts.manual &&
        baniId == null &&
        !PAATH_SKIP_SHABADS.has(cand.shabadId) &&
        session === sessionRef.current &&
        autopilotRef.current &&
        currentShabadIdRef.current === cand.shabadId
      ) {
        let lines = null;
        try {
          lines = await getPaathLines();
        } catch (_) {
          lines = null;
        }
        const paathBani = lines && lines.get(cand.verseId);
        if (
          paathBani != null &&
          session === sessionRef.current &&
          currentShabadIdRef.current === cand.shabadId &&
          !lockingRef.current &&
          autopilotLockRef.current
        ) {
          autopilotLockRef.current(
            { shabadId: `${BANI_KEY}${paathBani}`, verseId: cand.verseId, verse: cand.verse },
            { promote: true, startAt: true },
          );
          return;
        }
      }
      // Salok Mahalla 9 read to its end, and now Mundavani: a Bhog. Raagmala comes next, so the
      // reading goes on in Ang order.
      if (
        !opts.promote &&
        !opts.manual &&
        isBhogAfterSalokM9(baniIdOf(fromId), cand.shabadId) &&
        session === sessionRef.current &&
        autopilotRef.current &&
        currentShabadIdRef.current === cand.shabadId &&
        !lockingRef.current &&
        autopilotLockRef.current
      ) {
        sessionLog.logEvent('paath_seq_on', {
          session: sessionIdRef.current,
          shabadId: cand.shabadId,
          section: baniIdOf(fromId),
        });
        autopilotLockRef.current(
          { shabadId: cand.shabadId, verseId: cand.verseId, verse: cand.verse },
          { promote: true, window: true },
        );
        return;
      }
      // Two shabads of one Bani in recitation order: follow the whole Bani.
      if (
        !opts.promote &&
        baniId == null &&
        fromId != null &&
        fromId !== cand.shabadId &&
        session === sessionRef.current &&
        autopilotRef.current &&
        currentShabadIdRef.current === cand.shabadId
      ) {
        let index = null;
        try {
          index = await getBaniIndex();
        } catch (_) {
          index = null;
        }
        if (
          index &&
          session === sessionRef.current &&
          currentShabadIdRef.current === cand.shabadId &&
          !lockingRef.current
        ) {
          const prefer = baniPreference(index, recentShabadsRef.current.slice(0, -1));
          let bani =
            typeof fromId === 'number'
              ? findBaniSequence(index, fromId, cand.shabadId, prefer)
              : null;
          // Another Shabad in between (a wrong hop, or a line of an earlier piece) does not break the
          // order: the Shabads that left the screen within SWITCH_SPAN_BANI_AFTER_S count too, the
          // newest first. Never back to the Bani page just left.
          if (bani == null)
            recentShabadsRef.current
              .slice(0, -1)
              .reverse()
              .some((c) => {
                if (
                  c === fromId ||
                  c === cand.shabadId ||
                  Date.now() - (leftAtRef.current.get(c) || 0) > SWITCH_SPAN_BANI_AFTER_S * 1000
                )
                  return false;
                bani = findBaniSequence(index, c, cand.shabadId, prefer);
                if (bani === baniIdOf(fromId)) bani = null;
                if (bani != null) lockRouteRef.current = 'order-past-one'; // bench trace only
                return bani != null;
              });
          // The previous shabad may have been locked as the other Bani's copy of the
          // same Gurbani (Sohila's Gagan mai thaal before Aarti's next shabad).
          if (
            bani == null &&
            typeof fromId === 'number' &&
            (index.byShabad.get(fromId) || []).some((x) => PAATH_READ_BANIS.includes(x.bani))
          ) {
            let copies = null;
            try {
              copies = await paathCopies(fromId, index);
            } catch (_) {
              copies = null;
            }
            [...((copies && copies.values()) || [])].some((c) => {
              bani = findBaniSequence(index, c, cand.shabadId, prefer);
              return bani != null;
            });
            if (
              session !== sessionRef.current ||
              currentShabadIdRef.current !== cand.shabadId ||
              lockingRef.current
            ) {
              bani = null;
            }
          }
          // Akhand Paath through a section of Sri Guru Granth Sahib Ji (a Raag's Bhagat
          // Bani, a Vaar): the next Shabad, the one before read at a reading pace.
          if (
            bani != null &&
            AKHAND_SECTION_BANIS.has(bani) &&
            cand.shabadId === fromId + 1 &&
            readAtPaceRef.current(fromId) &&
            autopilotLockRef.current
          ) {
            sessionLog.logEvent('paath_seq_on', {
              session: sessionIdRef.current,
              shabadId: cand.shabadId,
              section: bani,
            });
            autopilotLockRef.current(
              { shabadId: cand.shabadId, verseId: cand.verseId, verse: cand.verse },
              { promote: true, window: true },
            );
          } else if (bani != null && autopilotLockRef.current) {
            autopilotLockRef.current(
              { shabadId: `${BANI_KEY}${bani}`, verseId: cand.verseId, verse: cand.verse },
              { promote: true, startAt: true },
            );
          }
        }
      }
    },
    [
      enterSearching,
      loadShabadProfile,
      loadBaniProfile,
      loadWindowProfile,
      getBaniIndex,
      getPaathLines,
    ],
  );
  autopilotLockRef.current = autopilotLock;

  // The Shabad the sound itself is sure of (engine/shabad-finder), next to the rules below, which
  // read the recognised text. Left to those rules alone: Banis, Akhand Paath, and katha or Ardas
  // (our Waheguru slide is up).
  const findBySound = useCallback(async () => {
    const finder = finderRef.current;
    if (!finder || !autopilotRef.current || lockingRef.current) return;
    const session = sessionRef.current;
    let onScreen = currentShabadIdRef.current;
    if (ngRef.current.hold) onScreen = 'other';
    else if (phaseRef.current === 'searching') onScreen = null;
    else if (paathSeqRef.current.on) onScreen = 'other';
    try {
      const found = await finder.look(onScreen);
      // Never back to the Shabad the sevadaar just left by hand.
      if (!found || (vetoRef.current && vetoRef.current.id === found.shabadId)) return;
      const profile = await loadShabadProfile(found.shabadId);
      if (
        session !== sessionRef.current ||
        !autopilotRef.current ||
        lockingRef.current ||
        finderRef.current !== finder ||
        (phaseRef.current !== 'searching' && currentShabadIdRef.current !== onScreen)
      )
        return;
      const at = profile.verses.findIndex((v) => v.verseId === found.verseId);
      lockRouteRef.current = 'sound'; // bench trace only
      autopilotLock({
        shabadId: found.shabadId,
        verseId: found.verseId,
        verse: profile.rawLines[at],
      });
    } catch (_) {
      // the rules below go on without it
    }
  }, [autopilotLock, loadShabadProfile]);

  // Akhand Paath: the reading crossed into Shabad `sid` of the window (follower output
  // `out`, a pangti of it). Open it on the screen at that pangti, the way a lock does, but
  // keep the follower: it already holds this Shabad and the next. The window for the new
  // position is built in the background and takes over at the next audio chunk.
  const seqCrossRef = useRef(null);
  seqCrossRef.current = (sid, out) => {
    const prof = curProfileRef.current;
    const from = currentShabadIdRef.current;
    const verse = (prof.rawLines || [])[out.lineIndex];
    const ps = paathSeqRef.current;
    ps.streak += 1;
    ps.cross = { sid: null, n: 0 };
    ps.backs = 0;
    if (currentShabadIdRef.current !== sid) curSinceRef.current = Date.now();
    currentShabadIdRef.current = sid;
    recentShabadsRef.current = [...recentShabadsRef.current.filter((x) => x !== sid), sid].slice(
      -RECENT_SHABADS,
    );
    curCursorPrevRef.current = out.lineIndex;
    lockedVerseRef.current = { verseId: out.verseId, verse };
    lastVerseRef.current = out.verseId;
    prevShabadRef.current = null;
    returnSlotRef.current = null;
    switchCandRef.current = null;
    setSwitchView(null);
    contextEvidenceRef.current = null;
    detectVotesRef.current = new Map();
    detectRowsRef.current = new Map();
    detectStableRef.current = { id: null, count: 0 };
    boardRef.current.follow({ now: Date.now(), cur: sid, sCur: 0.9, cands: [] });
    setBoard(boardRef.current.snapshot());
    setCurrentView({ id: sid, line: (prof.displayLines || [])[out.lineIndex] || '' });
    openShabadRef.current(sid, out.verseId, verse);
    lastAutoDecisionRef.current = Date.now();
    sessionLog.logEvent('paath_next', {
      session: sessionIdRef.current,
      from,
      to: sid,
      verseId: out.verseId,
      streak: ps.streak,
    });
    const session = sessionRef.current;
    const f = followerRef.current;
    loadWindowProfile(sid, 1)
      .then(async (profile) => {
        if (
          session !== sessionRef.current ||
          currentShabadIdRef.current !== sid ||
          followerRef.current !== f ||
          !paathSeqRef.current.on
        ) {
          return;
        }
        // (The Shabad just left rides along at the front of the window: its last pangti is
        // still in the recognizer's window and must neither read as a new Shabad to the
        // switch judge nor leave the follower lost.)
        const follower = await engine.createPaathFollower(profile.verses, {
          inputSr: sampleRateRef.current,
          akhand: true,
          hopS: 0.125,
        });
        if (currentShabadIdRef.current === sid && followerRef.current === f) {
          seqNextRef.current = { sid, profile, follower, from: f };
        }
      })
      .catch(() => {});
  };

  // Akhand Paath following ends (lines came back: sung, not read): the Shabad on screen
  // goes back to the Shabad follower, from the pangti being sung.
  const seqOffRef = useRef(null);
  seqOffRef.current = (out, why) => {
    const sid = currentShabadIdRef.current;
    const verse = ((curProfileRef.current && curProfileRef.current.rawLines) || [])[out.lineIndex];
    paathSeqRef.current = { ...PAATH_SEQ_OFF };
    seqNextRef.current = null;
    sessionLog.logEvent('paath_seq_off', { session: sessionIdRef.current, shabadId: sid, why });
    if (typeof sid === 'number' && verse && autopilotLockRef.current && !lockingRef.current) {
      autopilotLockRef.current({ shabadId: sid, verseId: out.verseId, verse }, { promote: true });
    }
  };

  // Akhand Paath detection, per follower output `out` of plain Shabad `sid`.
  const seqDetectRef = useRef(null);
  seqDetectRef.current = (sid, out) => {
    if (typeof sid !== 'number' || paathSeqRef.current.on) return;
    const prof = curProfileRef.current;
    if (!prof || prof.window || !followerRef.current || lockingRef.current) return;
    if (seqPaceRef.current.id !== sid) {
      // eligible: null = not checked yet, then true / false; prev = the Shabad before
      const prev = seqPaceRef.current.id != null ? { ...seqPaceRef.current, prev: null } : null;
      seqPaceRef.current = {
        prev,
        id: sid,
        last: -1,
        lines: new Set(),
        seen: [],
        sung: false,
        eligible: null,
      };
    }
    const sq = seqPaceRef.current;
    if (sq.sung || sq.eligible === false || out.lineIndex === sq.last) return;
    if (out.lineIndex < sq.last) {
      sq.sung = true; // a line came back: sung, not read (kirtan); never for this Shabad
      return;
    }
    if (!sq.lines.has(out.lineIndex)) {
      sq.seen.push({
        t: Date.now(),
        words: (curWordsComparedRef.current[out.lineIndex] || []).length,
      });
    }
    sq.lines.add(out.lineIndex);
    sq.last = out.lineIndex;
    if (sq.eligible == null && sq.lines.size >= PAATH_READ_LINES) {
      // Only a Shabad of Sri Guru Granth Sahib Ji that no Bani has (a Bani's own routes
      // follow its Shabads, e.g. Asa di Vaar, Rehras, Sohila).
      sq.eligible = 'checking';
      const session = sessionRef.current;
      Promise.all([
        getBaniIndex(),
        Promise.race([
          banidb.loadShabad(sid),
          new Promise((resolve) => {
            setTimeout(() => resolve(null), 4000);
          }),
        ]),
      ])
        .then(async ([index, rows]) => {
          const copies = await paathCopies(sid, index).catch(() => null);
          let src = null;
          try {
            src = rows && rows[0] && rows[0].Source ? rows[0].Source.SourceID : null;
          } catch (_) {
            src = null;
          }
          if (session !== sessionRef.current || seqPaceRef.current !== sq) return;
          sq.eligible =
            !!copies &&
            copies.size === 0 &&
            (index.byShabad.get(sid) || []).length === 0 &&
            src === 'G';
        })
        .catch(() => {
          if (seqPaceRef.current === sq) sq.eligible = false;
        });
      return;
    }
    if (sq.eligible !== true) return;
    const n = (prof.verses || []).length;
    // (Never on a short Shabad's last row alone: a short Shabad sung straight through once.)
    if (sq.lines.size < PAATH_SEQ_LINES || !n) return;
    // Reading pace: words of the lines finished per second (kirtan sung straight through
    // is slower), or simply a long run of lines in order.
    const { seen } = sq;
    if (seen.length < PAATH_SEQ_PACE_LINES) return;
    const span = (seen[seen.length - 1].t - seen[0].t) / 1000;
    const words = seen.slice(0, -1).reduce((m, x) => m + x.words, 0);
    if (!(span > 0 && words / span >= PAATH_SEQ_WPS) && sq.lines.size < PAATH_SEQ_LINES_SLOW)
      return;
    const verse = (prof.rawLines || [])[out.lineIndex];
    if (!verse || !autopilotLockRef.current) return;
    sq.eligible = false; // once per Shabad
    sessionLog.logEvent('paath_seq_on', {
      session: sessionIdRef.current,
      shabadId: sid,
      lines: sq.lines.size,
      wps: Math.round((words / span) * 100) / 100,
    });
    autopilotLockRef.current(
      { shabadId: sid, verseId: out.verseId, verse },
      { promote: true, window: true },
    );
  };

  // A sevadaar tap: adopt this shabad NOW through the same path every automatic
  // lock and switch uses, so following, the return slot and every rule behave
  // exactly as after an automatic switch. Nothing is remembered about the tap.
  const answerPresenceRef = useRef(() => {}); // set below, where the run is known to be visible
  const pickCandidate = useCallback(
    async (c) => {
      if (!c || c.shabadId == null || lockingRef.current) return;
      // Which card was tapped (place in the list, its % then), for the board timeline.
      if (SHADOW_BUILD && visibleRef.current)
        shadowBus.note({
          type: 'vf_pick',
          shabadId: c.shabadId,
          ...(c.pos != null ? { pos: c.pos } : { from: 'change' }),
          ...(c.pct != null ? { pct: Math.round(c.pct * 100) / 100 } : {}),
        });
      let verse = c.verse || null;
      try {
        if (!verse && c.verseId != null) verse = await banidb.getVerse(c.shabadId, c.verseId);
      } catch (_) {
        verse = null;
      }
      if (!verse) {
        setDetail('Could not open that Shabad');
        return;
      }
      vetoRef.current = null;
      answerPresenceRef.current('change');
      // The screen change this tap makes (after the follower is built) is the sevadaar's.
      vfScreenRef.current.tapUntil = Date.now() + 10000;
      autopilotLock({ shabadId: c.shabadId, verseId: c.verseId, verse }, { manual: true });
    },
    [autopilotLock],
  );

  // Each decode from the recognizer: turn it into Gurmukhi first-letters, slide
  // several n-grams across them, search banidb for each, and vote. Surface the
  // running shortlist, and auto-select once one shabad is confidently ahead.
  const handleTranscript = useCallback(
    async (text) => {
      if (!recognizingRef.current) return;
      const scale = searchScaleRef.current; // kirtan pace (see perSearch)
      // Lock evidence is kept per second only for a Shabad of a Bani (Paath, sung Banis); a kirtan
      // Shabad keeps today's per-search rules under the plain pace (sim 0.48: per-second evidence
      // on kirtan cost ~17 points right vs plain pacing; it is what lets Japji and Jaap lock).
      // Only a paath Bani's Shabads (PAATH_BANIS: Japji, Jaap, Anand, Savaiye, Chaupai, Aarti):
      // ordinary kirtan Shabads that merely appear in some Bani (Sukhmani, Asa di Vaar, Rehras)
      // keep the kirtan rules (sim 0.48: scaling every Shabad in the Bani index cost rn79 98 -> 14).
      const scaleFor = (sid) => {
        const idx = baniIndexReadyRef.current;
        if (!(scale > 1) || !idx || PAATH_SKIP_SHABADS.has(Number(sid))) return 1;
        const of = idx.byShabad.get(sid) || idx.byShabad.get(Number(sid)) || [];
        return of.some((x) => PAATH_BANIS.includes(x.bani)) ? scale : 1;
      };
      // Shadow activity log: words are being heard (singing or speech) right now.
      if (SHADOW_BUILD) shadowBus.heard(text || '');
      const session = sessionRef.current;
      // Accumulate distinct hypotheses while identifying the first Shabad.
      // Canonical retrieval supplies identities; recognized text is never displayed.
      if (autopilotRef.current && phaseRef.current === 'searching' && !lockingRef.current) {
        const prior = contextEvidenceRef.current;
        const memory =
          prior && prior.session === session ? prior : { session, step: 0, entries: [] };
        contextEvidenceRef.current = memory;
        memory.step += 1;
        const { step } = memory;
        memory.entries = memory.entries.filter((e) => step - e.step <= 24);
        const hyp = heardForComparing(text);
        // Pankti Cumulation clock: sung decodes fade the evidence, quiet ones (alaap, tabla) may freeze it
        if (PANKTI_CUMULATION_FIND > 0 && memory.kf)
          pcElapse(
            memory.kf,
            AP_REC_HOP_S,
            PC_FIND_FREEZE > 0 && hyp.length < PC_QUIET_LETTERS,
            PC_FIND,
          );
        if (hyp.length >= 8) {
          const acousticRecognizer = recognizerRef.current;
          const heardScores = acousticRecognizer?.scores; // what this text was read from
          transcriptAbortRef.current?.abort();
          const request = new AbortController();
          transcriptAbortRef.current = request;
          let leaders = await searchCanonicalText(text, 3 + DUP_AWARE_LOCK, request.signal);
          if (DUP_AWARE_LOCK) leaders = await distinctLeaders(leaders, 3);
          if (
            session !== sessionRef.current ||
            !recognizingRef.current ||
            phaseRef.current !== 'searching' ||
            lockingRef.current ||
            contextEvidenceRef.current !== memory ||
            memory.step !== step
          )
            return;
          const top = leaders?.[0];
          const margin = top ? top.score - (leaders[1]?.score || 0) : 0;
          if (
            MOOL_HOME > 0 &&
            top &&
            top.shabadId === 1 &&
            top.verseId === 1 &&
            top.score >= MOOL_HOME_MIN &&
            leaders[1] &&
            Math.abs(top.score - leaders[1].score) < 1e-9
          ) {
            const mm =
              memory.mool && step - memory.mool.last <= 4
                ? memory.mool
                : { hyps: new Set(), last: step };
            mm.hyps.add(hyp);
            mm.last = step;
            memory.mool = mm;
            if (mm.hyps.size >= MOOL_HOME) {
              let moolProfile;
              try {
                moolProfile = await loadShabadProfile(1);
              } catch (_) {
                return;
              }
              if (
                session !== sessionRef.current ||
                !recognizingRef.current ||
                phaseRef.current !== 'searching' ||
                lockingRef.current ||
                contextEvidenceRef.current !== memory ||
                memory.step !== step
              )
                return;
              const at = moolProfile.verses.findIndex((v) => v.verseId === 1);
              if (at >= 0) {
                lockRouteRef.current = 'mool'; // bench trace only
                autopilotLock({ shabadId: 1, verseId: 1, verse: moolProfile.rawLines[at] });
                return;
              }
            }
          }
          // Full-text pooling for PAATH_POOL_BANIS (Jaap): the top line keeps landing
          // on one of that Bani's shabads, whichever chhand it is.
          const stale = () =>
            session !== sessionRef.current ||
            !recognizingRef.current ||
            phaseRef.current !== 'searching' ||
            lockingRef.current ||
            contextEvidenceRef.current !== memory ||
            memory.step !== step;
          const poolIndex = await getBaniIndex().catch(() => null);
          if (stale()) return;
          const poolBaniOf = (l) =>
            l && poolIndex && !PAATH_SKIP_SHABADS.has(l.shabadId)
              ? (poolIndex.byShabad.get(l.shabadId) || [])
                  .map((x) => x.bani)
                  .find((b) => PAATH_POOL_BANIS.includes(b))
              : undefined;
          const poolTop =
            PAATH_POOL_NEAR > 0 && top
              ? (leaders || []).find(
                  (l) => l.score >= top.score - PAATH_POOL_NEAR && poolBaniOf(l) === AARTI_BANI,
                ) || top
              : top;
          const poolTied =
            PAATH_POOL_NO_TIE > 0 &&
            poolTop &&
            poolBaniOf(poolTop) === AARTI_BANI &&
            (leaders || []).some(
              (l) =>
                l.shabadId !== poolTop.shabadId &&
                (PAATH_POOL_NO_TIE > 1
                  ? (() => {
                      const bs = (poolIndex && poolIndex.byShabad.get(l.shabadId)) || [];
                      return bs.length > 0 && !bs.some((x) => x.bani === AARTI_BANI);
                    })()
                  : poolBaniOf(l) !== AARTI_BANI) &&
                Math.abs(l.score - poolTop.score) < 1e-6,
            );
          const poolBaniRaw = poolTied ? undefined : poolBaniOf(poolTop);
          // Japji pools only on a strong line match (PAATH_POOL_JAPJI_MIN).
          const poolBani =
            poolBaniRaw != null &&
            poolTop.score >= (poolBaniRaw === 2 ? PAATH_POOL_JAPJI_MIN : PAATH_POOL_TEXT_MIN)
              ? poolBaniRaw
              : undefined;
          memory.pool = [...(memory.pool || []), poolBani ?? null].slice(
            -perSearch(Math.max(PAATH_POOL_WINDOW, PAATH_POOL_WINDOW_AARTI), scale),
          );
          if (
            poolBani != null &&
            memory.pool
              .slice(
                -perSearch(
                  poolBani === AARTI_BANI && PAATH_POOL_WINDOW_AARTI > 0
                    ? PAATH_POOL_WINDOW_AARTI
                    : PAATH_POOL_WINDOW,
                  scale,
                ),
              )
              .filter((b) => b === poolBani).length >=
              perSearch(PAATH_POOL_HITS_BY_BANI[poolBani] || PAATH_POOL_HITS, scale)
          ) {
            let poolProfile;
            try {
              poolProfile = await loadShabadProfile(poolTop.shabadId);
            } catch (_) {
              return;
            }
            if (stale()) return;
            const at = poolProfile.verses.findIndex((v) => v.verseId === poolTop.verseId);
            if (at >= 0) {
              memory.pool = [];
              lockRouteRef.current = 'pool-jaap'; // bench trace only
              autopilotLock({
                shabadId: poolTop.shabadId,
                verseId: poolTop.verseId,
                verse: poolProfile.rawLines[at],
                poolBani,
              });
              return;
            }
          }
          if (
            top &&
            top.score >= FIND_PAATH_TEXT_MIN &&
            margin >= AP_LOCK_TEXT_MARGIN &&
            leaders.length >= 3 &&
            heardScores
          ) {
            try {
              const profiles = await Promise.all(leaders.map((c) => loadShabadProfile(c.shabadId)));
              if (
                session !== sessionRef.current ||
                !recognizingRef.current ||
                phaseRef.current !== 'searching' ||
                lockingRef.current ||
                recognizerRef.current !== acousticRecognizer ||
                contextEvidenceRef.current !== memory ||
                memory.step !== step
              )
                return;
              if (!memory.acousticSP) memory.acousticSP = AcousticSP.load();
              const scored = profiles
                .map((profile, index) => ({
                  id: leaders[index].shabadId,
                  score: Math.max(
                    ...profile.displayLines.map((line) => {
                      // The pangti's own pieces, each exactly as written (split only at spaces,
                      // dandas and numbers), encoded one after another.
                      const tokens = pangtiPieces(line).flatMap((piece) =>
                        memory.acousticSP.encode(piece),
                      );
                      return tokens.length ? ctcScore(heardScores, tokens) : -Infinity;
                    }),
                  ),
                }))
                .sort((a, b) => b.score - a.score);
              memory.acousticVotes = (memory.acousticVotes || []).filter(
                (v) => step - v.step <= 16,
              );
              if (
                scored[0].id === top.shabadId &&
                scored[0].score - scored[1].score >= 0.05 &&
                !memory.acousticVotes.some((v) => v.hyp === hyp)
              ) {
                memory.acousticVotes.push({ id: top.shabadId, step, hyp });
              }
              const agreeing = memory.acousticVotes.filter((v) => v.id === top.shabadId);
              if (
                agreeing.length >= FIND_PAATH_VOTES &&
                step - agreeing[0].step >= FIND_PAATH_SPAN &&
                scored[0].id === top.shabadId &&
                scored[0].score - scored[1].score >= 0.05
              ) {
                const profile = profiles[0];
                const canonicalIndex = profile.verses.findIndex((v) => v.verseId === top.verseId);
                if (canonicalIndex >= 0) {
                  lockRouteRef.current = 'find-paath'; // bench trace only
                  autopilotLock({
                    shabadId: top.shabadId,
                    verseId: top.verseId,
                    verse: profile.displayLines[canonicalIndex],
                  });
                  return;
                }
              }
            } catch (_) {
              // Optional acoustic assistance must not prevent existing acquisition.
              if (
                session !== sessionRef.current ||
                contextEvidenceRef.current !== memory ||
                memory.step !== step
              )
                return;
            }
          }
          if (PANKTI_CUMULATION_FIND > 0 && top && hyp !== memory.kfHyp) {
            memory.kfHyp = hyp;
            if (!memory.kf) memory.kf = new Map();
            const ev = pcAddHit(
              memory.kf,
              { shabadId: top.shabadId, verseId: top.verseId, score: top.score, margin },
              PC_FIND,
            );
            let lockId = ev && ev.ready ? top.shabadId : null;
            let lockVerse = top.verseId;
            if (PC_FIND_FRAG > 0 && lockId == null) {
              const words = String(text || '')
                .trim()
                .split(/\s+/);
              const pieces = [];
              let cur = [];
              for (let i = words.length - 1; i >= 0 && pieces.length < PC_FRAG_PIECES; i -= 1) {
                cur.unshift(words[i]); // whole words only
                if (heardForComparing(cur.join(' ')).length >= PC_FRAG_LETTERS) {
                  pieces.push(cur.join(' '));
                  cur = [];
                }
              }
              for (let i = 0; i < pieces.length && lockId == null; i += 1) {
                // eslint-disable-next-line no-await-in-loop
                let fl = await searchCanonicalText(pieces[i], 3 + DUP_AWARE_LOCK, request.signal);
                // eslint-disable-next-line no-await-in-loop
                if (DUP_AWARE_LOCK && fl) fl = await distinctLeaders(fl, 2);
                if (stale()) return;
                const f0 = fl?.[0];
                const fe =
                  f0 &&
                  pcAddHit(
                    memory.kf,
                    {
                      shabadId: f0.shabadId,
                      verseId: f0.verseId,
                      score: f0.score,
                      margin: f0.score - (fl[1]?.score || 0),
                      w: PC_FRAG.w,
                    },
                    { ...PC_FIND, minScore: PC_FRAG.minScore, minMargin: PC_FRAG.minMargin },
                  );
                if (fe && fe.ready) {
                  lockId = f0.shabadId;
                  lockVerse = f0.verseId;
                }
              }
            }
            if (
              lockId != null &&
              PC_FIND_PAATH_SKIP > 0 &&
              poolIndex &&
              (poolIndex.byShabad.get(lockId) || []).some((x) => PAATH_READ_BANIS.includes(x.bani))
            )
              lockId = null;
            if (lockId != null) {
              let profile;
              try {
                profile = await loadShabadProfile(lockId);
              } catch (_) {
                return;
              }
              if (stale()) return;
              const at = profile.verses.findIndex((v) => v.verseId === lockVerse);
              if (at >= 0) {
                memory.kf = null;
                lockRouteRef.current = 'find-pangti'; // bench trace only
                autopilotLock({
                  shabadId: lockId,
                  verseId: lockVerse,
                  verse: profile.displayLines[at],
                });
                return;
              }
            }
          }
          if (top) {
            if (!memory.entries.some((e) => e.hyp === hyp)) {
              memory.entries.push({
                step,
                at: Date.now(),
                hyp,
                candidates: leaders,
                anchor: top.score >= 0.8 && margin >= 0.2,
              });
            }
            memory.entries = memory.entries.slice(-perSearch(12, scaleFor(top.shabadId)));
            const tally = new Map();
            memory.entries.forEach((e) =>
              e.candidates.forEach((candidate, rank) => {
                if (candidate.score < 0.2) return;
                const acc = tally.get(candidate.shabadId) || {
                  id: candidate.shabadId,
                  count: 0,
                  score: 0,
                  wins: 0,
                  anchor: false,
                  verses: new Set(),
                };
                acc.count += 1;
                acc.score += candidate.score;
                if (
                  rank === 0 &&
                  (!e.candidates[1] || e.candidates[0].score > e.candidates[1].score + 1e-9)
                ) {
                  acc.wins += 1;
                  acc.verses.add(candidate.verseId);
                  acc.anchor = acc.anchor || e.anchor;
                }
                tally.set(candidate.shabadId, acc);
              }),
            );
            const rankedContext = [...tally.values()].sort((a, b) => b.score - a.score);
            const winner = rankedContext[0];
            // Panel only: how far each lock route has got, so the box shows the Shabad
            // that is actually being built toward, not just first-letter guesses.
            {
              const prog = new Map();
              const bump = (id, verseId, p) => {
                const cur = prog.get(id);
                if (!cur || p > cur.p) prog.set(id, { p, verseId: verseId ?? cur?.verseId });
              };
              rankedContext.forEach((c) => {
                // Same gates as the lock below, so a full bar means a lock is due.
                const p =
                  Math.min(
                    c.count / perSearch(6, scaleFor(c.id)),
                    c.wins / perSearch(4, scaleFor(c.id)),
                  ) * (lineEvidenceOk(c) ? 1 : 0.7);
                bump(c.id, (leaders.find((l) => l.shabadId === c.id) || {}).verseId, p);
              });
              if (poolBani != null)
                bump(
                  top.shabadId,
                  top.verseId,
                  memory.pool.filter((b) => b === poolBani).length /
                    perSearch(PAATH_POOL_HITS_BY_BANI[poolBani] || PAATH_POOL_HITS, scale),
                );
              const agreeingNow = (memory.acousticVotes || []).filter(
                (v) => v.id === top.shabadId,
              ).length;
              if (agreeingNow) bump(top.shabadId, top.verseId, agreeingNow / 3);
              const items = [...prog.entries()]
                .map(([id, v]) => ({ shabadId: id, verseId: v.verseId, pct: Math.min(0.95, v.p) }))
                .sort((a, b) => b.pct - a.pct)
                .slice(0, 3);
              items.forEach((it) => {
                if (boardRef.current.known(it.shabadId) || it.verseId == null) return;
                banidb
                  .getVerse(it.shabadId, it.verseId)
                  .then((verse) => {
                    if (verse)
                      boardRef.current.remember({
                        shabadId: it.shabadId,
                        verseId: it.verseId,
                        verse,
                      });
                  })
                  .catch(() => {});
              });
              boardRef.current.progress(items, Date.now());
              publishBoard();
            }
            if (
              winner?.id === top.shabadId &&
              margin >= AP_LOCK_TEXT_MARGIN &&
              winner.count >= perSearch(6, scaleFor(winner.id)) &&
              winner.wins >= perSearch(4, scaleFor(winner.id)) &&
              (scaleFor(winner.id) <= 1 ||
                winSpanMs(memory.entries, winner.id) >= LOCK_WIN_SPAN_MS) &&
              lineEvidenceOk(winner) &&
              winner.score - (rankedContext[1]?.score || 0) >=
                (scaleFor(winner.id) > 1 ? 1 / scaleFor(winner.id) : 1)
            ) {
              let profile;
              try {
                profile = await loadShabadProfile(top.shabadId);
              } catch (_) {
                return;
              }
              if (
                session !== sessionRef.current ||
                !recognizingRef.current ||
                phaseRef.current !== 'searching' ||
                lockingRef.current ||
                contextEvidenceRef.current !== memory ||
                memory.step !== step
              )
                return;
              const canonicalIndex = profile.verses.findIndex((v) => v.verseId === top.verseId);
              if (canonicalIndex >= 0) {
                lockRouteRef.current = 'find-context'; // bench trace only
                autopilotLock({
                  shabadId: top.shabadId,
                  verseId: top.verseId,
                  verse: profile.displayLines[canonicalIndex],
                });
                return;
              }
            }
          }
        }
      } else contextEvidenceRef.current = null;
      if (
        PANKTI_CUMULATION_SWITCH > 0 &&
        autopilotRef.current &&
        phaseRef.current === 'following' &&
        !lockingRef.current
      ) {
        const curId = currentShabadIdRef.current;
        if (kfSwitchRef.current.cur !== curId || kfSwitchRef.current.session !== session)
          kfSwitchRef.current = { cur: curId, session, store: new Map(), last: '', rep: new Map() };
        const ks = kfSwitchRef.current;
        const kfHeard = heardForComparing(text);
        if (curId != null && baniIdOf(curId) == null) {
          pcElapse(ks.store, AP_REC_HOP_S, kfHeard.length < PC_QUIET_LETTERS, PC_SWITCH);
          if (kfHeard.length >= PC_SWITCH_MIN_LETTERS && kfHeard !== ks.last) {
            ks.last = kfHeard;
            const ctl = new AbortController();
            let found = await searchCanonicalText(text, 4, ctl.signal);
            if (found && DUP_AWARE_LOCK) found = await distinctLeaders(found, 2);
            ks.found = found;
            ks.foundHyp = kfHeard;
            const kfStale = () =>
              session !== sessionRef.current ||
              !recognizingRef.current ||
              phaseRef.current !== 'following' ||
              lockingRef.current ||
              kfSwitchRef.current !== ks ||
              currentShabadIdRef.current !== curId;
            if (kfStale()) return;
            const k0 = found?.[0];
            const vetoed = vetoRef.current && vetoRef.current.id === k0?.shabadId;
            const same = k0 && (k0.shabadId === curId || (await isSameGurbani(k0.shabadId, curId)));
            if (kfStale()) return;
            if (k0 && !same && !vetoed) {
              const ev = pcAddHit(
                ks.store,
                {
                  shabadId: k0.shabadId,
                  verseId: k0.verseId,
                  score: k0.score,
                  margin: k0.score - (found[1]?.score || 0),
                },
                PC_SWITCH,
              );
              let repeated = false;
              const kfMargin = k0.score - (found[1]?.score || 0);
              if (
                PC_SWITCH_REPEAT > 0 &&
                k0.score >= PC_REPEAT.minScore &&
                kfMargin >= PC_REPEAT.minMargin
              ) {
                const key = `${k0.shabadId}:${k0.verseId}`;
                const now = Date.now() / 1000;
                const r = ks.rep.get(key) || { n: 0, last: -Infinity };
                if (now - r.last >= PC_REPEAT.gapS) r.n += 1;
                r.last = now;
                ks.rep.set(key, r);
                repeated = r.n >= PC_REPEAT.times;
              }
              if ((ev && ev.ready) || repeated) {
                let profile;
                try {
                  profile = await loadShabadProfile(k0.shabadId);
                } catch (_) {
                  profile = null;
                }
                if (kfStale()) return;
                const at = profile ? profile.verses.findIndex((v) => v.verseId === k0.verseId) : -1;
                if (at >= 0) {
                  if (SHADOW_BUILD) diag(`vf pankti cumulation switch -> ${k0.shabadId}`);
                  lockRouteRef.current = 'pangti'; // bench trace only
                  autopilotLock({
                    shabadId: k0.shabadId,
                    verseId: k0.verseId,
                    verse: profile.displayLines[at],
                  });
                  return;
                }
              }
            }
          }
        }
      }
      // YOUNG_VOTE_S: a young kirtan Shabad on screen, the search keeps naming one other Shabad and never this one.
      if (
        YOUNG_VOTE_S > 0 &&
        autopilotRef.current &&
        phaseRef.current === 'following' &&
        !lockingRef.current &&
        !isMiscSlideRef.current &&
        !seekingRef.current &&
        currentShabadIdRef.current != null &&
        baniIdOf(currentShabadIdRef.current) == null &&
        guruNow(ngRef.current.names, Date.now()) == null && // a Guru Sahib's name, not a new Shabad
        Date.now() - curSinceRef.current < YOUNG_VOTE_S * 1000
      ) {
        const yv = youngVoteRef.current;
        const curY = currentShabadIdRef.current;
        if (yv.cur === curY && yv.win.length && !yv.win.some((x) => x.curIn)) {
          const firstAt = new Map();
          const counts = new Map();
          let fire = false;
          yv.win.forEach((x) => {
            if (x.id == null || x.id === curY || x.id === YOUNG_VOTE_SKIP || x.s < YOUNG_VOTE_MIN)
              return;
            if (!firstAt.has(x.id)) firstAt.set(x.id, x.t);
            const n = (counts.get(x.id) || 0) + 1;
            counts.set(x.id, n);
            if (n >= YOUNG_VOTE_N && x.t - firstAt.get(x.id) >= YOUNG_VOTE_SPAN_S * 1000)
              fire = true;
          });
          if (fire) {
            sessionLog.logEvent('stale_release', {
              session: sessionIdRef.current,
              from: curY,
              youngVote: 1,
            });
            if (typeof __recordRoute === 'function')
              __recordRoute({ route: 'young-vote-release', from: curY });
            yv.win = [];
            seekingRef.current = true; // our seeking slide: the next lock takes it down
            try {
              setMiscSlideText(slideStrings.waheguru);
              setIsMiscSlide(true, true);
            } catch (_) {
              /* Closing store. */
            }
            if (ngEnterSearchingRef.current) ngEnterSearchingRef.current();
            return;
          }
        }
      }
      // STALE_HOLD_ASA_S: Asa Di Vaar on screen, singing heard, and the follower has not moved to another pangti of the
      // Vaar for this many heard seconds: a Shabad is being sung between Pauris. Waheguru slide up, back to searching.
      if (
        STALE_HOLD_ASA_S > 0 &&
        autopilotRef.current &&
        phaseRef.current === 'following' &&
        !lockingRef.current &&
        baniIdOf(currentShabadIdRef.current) === SWITCH_SPAN_ASA_BANI
      ) {
        const st = asaStallRef.current;
        const cursorNow = curCursorRef.current;
        if (st.session !== session || st.cursor !== cursorNow) {
          st.session = session;
          st.cursor = cursorNow;
          st.heardS = 0;
        } else if (
          heardForComparing(text).length >= PC_QUIET_LETTERS &&
          !simranHeard(ngRef.current.simran, Date.now())
        ) {
          let fits = false;
          if (STALE_HOLD_ASA_FIT > 0 && cursorNow != null && curLinesComparedRef.current) {
            const near =
              STALE_HOLD_ASA_FIT_ALL > 0
                ? curLinesComparedRef.current
                : curLinesComparedRef.current.slice(
                    Math.max(0, cursorNow - BANI_CUR_SPAN),
                    cursorNow + BANI_CUR_SPAN + 1,
                  );
            fits =
              maxLineScore(
                heardForComparing(text).slice(-SWITCH_HYP_SLICE),
                near,
                SWITCH_CAND_MIN_LINE_CHARS,
              ) >= STALE_HOLD_ASA_FIT;
          }
          if (!fits) st.heardS += AP_REC_HOP_S;
          else if (STALE_HOLD_ASA_RESET > 0) st.heardS = 0;
        }
        let asaVoteOk = true;
        if (STALE_HOLD_ASA_VOTE > 0 && st.heardS >= STALE_HOLD_ASA_S) {
          const counts = new Map();
          let bestN = 0;
          asaVoteRef.current.forEach((x) => {
            if (x.id == null || x.id === STALE_HOLD_ASA_VOTE_SKIP) return;
            if (curBaniShabadsRef.current && curBaniShabadsRef.current.has(x.id)) return;
            const n = (counts.get(x.id) || 0) + 1;
            counts.set(x.id, n);
            if (n > bestN) bestN = n;
          });
          asaVoteOk = bestN >= STALE_HOLD_ASA_VOTE;
        }
        if (
          st.heardS >= STALE_HOLD_ASA_S &&
          asaVoteOk &&
          !isMiscSlideRef.current &&
          !seekingRef.current
        ) {
          const fromId = currentShabadIdRef.current;
          sessionLog.logEvent('stale_release', {
            session: sessionIdRef.current,
            from: fromId,
            asaStallS: Math.round(st.heardS),
          });
          if (typeof __recordRoute === 'function')
            __recordRoute({
              route: 'asa-stall-release',
              from: fromId,
              unfitS: Math.round(st.heardS),
            });
          st.heardS = 0;
          seekingRef.current = true; // our seeking slide: the next lock takes it down
          try {
            setMiscSlideText(slideStrings.waheguru);
            setIsMiscSlide(true, true);
          } catch (_) {
            /* Closing store. */
          }
          if (ngEnterSearchingRef.current) ngEnterSearchingRef.current();
          return;
        }
      }
      // --- Fragment confirm (fragmentConfirm.js): short pieces of the next pangti, scored
      // against every Shabad on the board; the panel shows the weight rising. ---
      if (
        PANKTI_FRAGMENT_CONFIRM > 0 &&
        autopilotRef.current &&
        phaseRef.current === 'following' &&
        !lockingRef.current &&
        currentShabadIdRef.current != null &&
        baniIdOf(currentShabadIdRef.current) == null
      ) {
        // Runs here, before the first-letter gate below: a piece of one or two words (the case
        // that matters: a slow pangti heard in 5-9 letter pieces) never reaches the judge.
        const curId = currentShabadIdRef.current;
        const hypFull = heardForComparing(text).slice(-SWITCH_HYP_SLICE);
        {
          const fr = fragRef.current;
          if (fr.cur !== curId || fr.session !== session) {
            fr.cur = curId;
            fr.session = session;
            fr.store = new Map();
            fr.recent = new Map();
            fr.hitAt = new Map();
            fr.since = Date.now();
          }
          fragElapse(fr.store, AP_REC_HOP_S, hypFull.length < PC_QUIET_LETTERS, PC_FRAGMENT);
          const nowMs = Date.now();
          // Nominate the top Shabad of the full-text search for a long enough piece (reusing
          // Pankti Cumulation (switch)'s search of this decode when it ran).
          const heardAll = heardForComparing(text);
          if (heardAll.length >= PC_SWITCH_MIN_LETTERS && heardAll !== fr.searched) {
            fr.searched = heardAll;
            const ks = kfSwitchRef.current;
            let found = ks.foundHyp === heardAll ? ks.found : null;
            if (!found) {
              const ctl = new AbortController();
              found = await searchCanonicalText(text, 4, ctl.signal);
              if (found && DUP_AWARE_LOCK) found = await distinctLeaders(found, 2);
              if (
                session !== sessionRef.current ||
                !recognizingRef.current ||
                phaseRef.current !== 'following' ||
                lockingRef.current ||
                currentShabadIdRef.current !== curId
              )
                return;
            }
            const f0 = found?.[0];
            const margin = f0 ? f0.score - (found[1]?.score || 0) : 0;
            if (f0 && f0.shabadId !== curId && margin >= PC_FRAGMENT_NOMINATE_MARGIN) {
              fr.top = { id: f0.shabadId, at: nowMs };
            }
          }
          const change = shelfRef.current.changeCard(nowMs);
          const ids = [];
          const addId = (id, role) => {
            // Shabads only: a Bani card ('bani:<id>') has no Shabad profile to load, and a string id
            // crashes the Realm query (the 10.0.3 crash on 30 GAB recordings).
            if (!Number.isSafeInteger(id) || id === curId || ids.some((x) => x.id === id)) return;
            if (vetoRef.current && vetoRef.current.id === id) return;
            if (curBaniShabadsRef.current && curBaniShabadsRef.current.has(id)) return;
            if (knownSame(curId, id)) return;
            ids.push({ id, role });
          };
          if (change) addId(change.shabadId, 'change');
          if (fr.top && nowMs - fr.top.at <= PC_FRAGMENT_NOMINATE_S * 1000)
            addId(fr.top.id, 'change');
          // Shabads already carrying weight from earlier pieces stay candidates while it lasts.
          fr.store.forEach((lines, id) => {
            let w = 0;
            lines.forEach((x) => {
              w += x;
            });
            if (w >= 0.3) addId(id, 'list');
          });
          boardRef.current
            .evidenceSnapshot(nowMs)
            .slice(0, PC_FRAGMENT_CANDS)
            .forEach((e) => addId(e.shabadId, 'list'));
          if (PC_FRAGMENT_RETURN > 0 && prevShabadRef.current)
            addId(prevShabadRef.current.id, 'change');
          [switchCandRef.current, backstopRef.current, returnSlotRef.current].forEach(
            (slot) => slot && addId(slot.shabadId, 'list'),
          );
          const cands = [];
          let loads = 0;
          const fc = fragCacheRef.current;
          ids.slice(0, PC_FRAGMENT_CANDS).forEach(({ id, role }) => {
            const prof =
              (fc.get(id) && fc.get(id).linesCompared ? fc.get(id) : null) ||
              lineCacheRef.current.get(id);
            if (prof && prof.linesCompared) {
              const real = prof.linesCompared.filter(
                (l) => l && l.length >= PC_FRAGMENT.minLineLetters,
              ).length;
              if (!(PC_FRAGMENT_MIN_PANGTIS > 0 && real < PC_FRAGMENT_MIN_PANGTIS))
                cands.push({
                  id,
                  role,
                  linesCompared: prof.linesCompared,
                  prof,
                  // PC_FR_COMMON_W: which pangtis are mostly very common words (whole words, never split;
                  // each word read as the database gives it, see isCommonWord)
                  common:
                    PC_FR_COMMON_W > 0
                      ? (prof.verses || []).map((v) => {
                          const ws = (v.words || [])
                            .map((w) => new Compared(w))
                            .filter((w) => w.length);
                          return (
                            ws.length > 0 &&
                            ws.filter(isCommonWord).length / ws.length >= PC_FR_COMMON_SHARE
                          );
                        })
                      : null,
                });
            } else if (!fc.has(id) && loads < 2) {
              loads += 1;
              if (fc.size >= PC_FRAGMENT_CACHE) {
                const oldest = fc.keys().next();
                if (!oldest.done) fc.delete(oldest.value);
              }
              const pendingProfile = {};
              fc.set(id, pendingProfile);
              loadShabadProfile(id)
                .then((q) => {
                  if (session === sessionRef.current && fc.get(id) === pendingProfile)
                    fc.set(id, q);
                })
                .catch(() => {
                  if (fc.get(id) === pendingProfile) fc.delete(id);
                });
            }
          });
          const r =
            PC_FR_SKIP_SIMRAN && simranHeard(ngRef.current.simran, Date.now())
              ? { hits: [], ready: null, sCur: 0 }
              : fragStep(
                  fr.store,
                  { hyp: hypFull, cur: { linesCompared: curLinesComparedRef.current }, cands },
                  partialRatio,
                  PC_FRAGMENT,
                );
          if (r.hits.length) {
            r.hits.forEach((h) => {
              if (h.w >= 1) fr.recent.set(h.id, { at: nowMs, index: h.index, len: hypFull.length });
              if (!fr.hitAt.has(h.id)) fr.hitAt.set(h.id, new Map());
              fr.hitAt.get(h.id).set(h.index, nowMs);
            });
            const named = r.hits.map((h) => {
              const c = cands.find((x) => x.id === h.id);
              const v = (c && c.prof.verses[h.index]) || {};
              return {
                shabadId: h.id,
                verseId: v.verseId,
                line: (c && c.prof.displayLines[h.index]) || '',
                score: h.s,
              };
            });
            boardRef.current.fragments({ now: nowMs, cur: curId, sCur: r.sCur, cands: named });
            sessionLog.logEvent('pc_fragment', {
              session: sessionIdRef.current,
              cur: curId,
              heard: hypFull.length,
              hits: r.hits.map((h) => ({ id: h.id, index: h.index, s: +h.s.toFixed(2), w: h.w })),
              ready: r.ready,
            });
          }
          let gate = null;
          if (r.sCur >= PC_FRAGMENT_CUR_FIT) fr.curFitAt = nowMs;
          const staleS =
            STALE_HOLD_ASA_S > 0 && baniIdOf(curId) === SWITCH_SPAN_ASA_BANI
              ? STALE_HOLD_ASA_S
              : STALE_HOLD_S;
          if (staleS > 0 || SEEK_MAX_S > 0) {
            if (r.sCur >= PC_FRAGMENT_CUR_FIT || fr.staleCur !== curId) {
              fr.staleCur = curId;
              fr.unfitS = 0;
            } else if (
              hypFull.length >= PC_QUIET_LETTERS &&
              !simranHeard(ngRef.current.simran, nowMs) &&
              guruNow(ngRef.current.names, nowMs) == null
            )
              fr.unfitS = (fr.unfitS || 0) + AP_REC_HOP_S;
            const seekLong =
              SEEK_MAX_S > 0 &&
              seekingRef.current &&
              nowMs - (fr.seekUpAt || nowMs) >= SEEK_MAX_S * 1000;
            if (
              seekLong ||
              (staleS > 0 && fr.unfitS >= staleS && !isMiscSlideRef.current && !seekingRef.current)
            ) {
              sessionLog.logEvent('stale_release', {
                session: sessionIdRef.current,
                from: curId,
                unfitS: Math.round(fr.unfitS),
              });
              if (typeof __recordRoute === 'function')
                __recordRoute({
                  route: seekLong ? 'seek-long-release' : 'stale-release',
                  from: curId,
                  unfitS: Math.round(fr.unfitS),
                });
              fr.unfitS = 0;
              seekingRef.current = true; // our seeking slide: the next lock takes it down
              try {
                setMiscSlideText(slideStrings.waheguru);
                setIsMiscSlide(true, true);
              } catch (_) {
                /* Closing store. */
              }
              if (ngEnterSearchingRef.current) ngEnterSearchingRef.current();
              return;
            }
          }
          if (
            r.ready &&
            PC_FRAGMENT_CUR_HOLD_S > 0 &&
            nowMs - (fr.curFitAt || 0) < PC_FRAGMENT_CUR_HOLD_S * 1000
          )
            gate = 'curfit';
          if (r.ready) {
            const rc = cands.find((x) => x.id === r.ready.id);
            const need =
              rc && rc.role === 'change' ? PC_FRAGMENT.distinctChange : PC_FRAGMENT.distinctList;
            if (PC_FRAGMENT_FRESH_S > 0) {
              const ha = fr.hitAt.get(r.ready.id);
              let fresh = 0;
              (fr.store.get(r.ready.id) || new Map()).forEach((w, i) => {
                if (w >= 0.3 && ha && ha.get(i) >= nowMs - PC_FRAGMENT_FRESH_S * 1000) fresh += 1;
              });
              if (fresh < need) gate = 'fresh';
            }
            if (PC_FRAGMENT_COOLDOWN_S > 0 && nowMs - fr.since < PC_FRAGMENT_COOLDOWN_S * 1000)
              gate = gate || 'cooldown';
            if (
              PC_FRAGMENT_MIN_LETTERS_CONFIRM > 0 &&
              hypFull.length < PC_FRAGMENT_MIN_LETTERS_CONFIRM
            )
              gate = gate || 'letters';
            const lines = fr.store.get(r.ready.id);
            const dump = [];
            if (lines)
              lines.forEach((w, i) => {
                const ha = fr.hitAt.get(r.ready.id);
                dump.push(
                  `${i}:${w.toFixed(2)}@${ha && ha.get(i) ? ((nowMs - ha.get(i)) / 1000).toFixed(1) : '?'}s`,
                );
              });
          }
          if (
            r.ready &&
            !gate &&
            nowMs - fr.lastConfirm >= PC_FRAGMENT_GAP_S * 1000 &&
            !lockingRef.current &&
            session === sessionRef.current &&
            recognizingRef.current &&
            phaseRef.current === 'following' &&
            currentShabadIdRef.current === curId
          ) {
            const c = cands.find((x) => x.id === r.ready.id);
            const v = (c && c.prof.verses[r.ready.index]) || {};
            if (
              v.verseId &&
              !(PC_FRAGMENT_NO_WAHEGURU_SHABAD > 0 && waheguruShabad(c.prof.displayLines))
            ) {
              if (SHADOW_BUILD) diag(`vf fragment confirm -> ${r.ready.id}`);
              fr.store = new Map();
              fr.lastConfirm = nowMs;
              lockRouteRef.current = 'fragment'; // bench trace only
              await autopilotLock({
                shabadId: r.ready.id,
                verseId: v.verseId,
                verse: c.prof.displayLines[r.ready.index],
              });
              return;
            }
          }
        }
      }

      // Search uses ASCII-font first letters (the DB's FirstLetterStr encoding).
      // The recognizer's unverified text is never a display or canonical source.
      const fl = toAsciiFirstLetters(text);
      const shortJudge =
        JUDGE_SHORT_LETTERS > 0 &&
        !!autopilotRef.current &&
        phaseRef.current === 'following' &&
        fl.length < DETECT_MIN_LETTERS &&
        fl.length >= JUDGE_SHORT_LETTERS &&
        heardForComparing(text).length >= SWITCH_HYP_MIN &&
        (JUDGE_SHORT_UNHEARD_S <= 0 ||
          (ngRef.current.hops || []).filter(
            (h) => h.t > Math.max(ngRef.current.lastFit || 0, curSinceRef.current || 0),
          ).length *
            AP_REC_HOP_S >=
            JUDGE_SHORT_UNHEARD_S);
      if (!shortJudge) {
        if (fl.length < DETECT_MIN_LETTERS) return;
      }
      const sequence = ++transcriptSeqRef.current;
      const phase = phaseRef.current;
      const originShabad = currentShabadIdRef.current;
      transcriptAbortRef.current?.abort();
      const abort = new AbortController();
      transcriptAbortRef.current = abort;
      const isCurrentTranscript = () =>
        session === sessionRef.current &&
        sequence === transcriptSeqRef.current &&
        recognizingRef.current &&
        phase === phaseRef.current &&
        originShabad === currentShabadIdRef.current;

      // Fade prior evidence a touch each decode so the tally tracks what's being
      // sung now, not a false start from a few seconds ago.
      const votes = detectVotesRef.current;
      if (!shortJudge)
        votes.forEach((v, k) => {
          const sk = scaleFor(k);
          const nv = v * (sk > 1 ? DETECT_VOTE_DECAY ** sk : DETECT_VOTE_DECAY);
          if (nv < 0.4) votes.delete(k);
          else votes.set(k, nv);
        });

      // Build the query set: contiguous n-grams (CONTAINS — tolerant of errors in
      // the surrounding letters), a couple of leave-one-out variants of the recent
      // window (tolerates ONE spurious inserted letter), and a start-anchored query
      // (BEGINSWITH — a shabad that begins with what's sung is a strong match).
      const queries = [];
      const seenQ = new Set();
      const addQ = (q, w, type) => {
        if (!q || q.length < 4 || queries.length >= DETECT_MAX_GRAMS) return;
        const key = `${type}:${q}`;
        if (seenQ.has(key)) return;
        seenQ.add(key);
        queries.push({ q, w, type });
      };
      // Start-anchored first (strongest signal), then sliding windows most-recent
      // and longest first, then one-letter-drop variants of the recent window.
      addQ(fl.slice(0, Math.min(fl.length, 8)), START_MATCH_WEIGHT, FIRST_LETTERS_START);
      for (let gi = 0; gi < GRAM_SIZES.length; gi += 1) {
        const k = GRAM_SIZES[gi];
        if (fl.length < k) continue; // eslint-disable-line no-continue
        for (let s = fl.length - k; s >= 0; s -= 1)
          addQ(fl.slice(s, s + k), k, FIRST_LETTERS_ANYWHERE);
      }
      const tail = fl.slice(-8);
      for (let d = 1; d < tail.length - 1; d += 1) {
        addQ(tail.slice(0, d) + tail.slice(d + 1), tail.length - 1, FIRST_LETTERS_ANYWHERE);
      }
      if (!queries.length && !shortJudge) return;

      const results = await Promise.all(
        queries.map((g) =>
          banidb
            .query(g.q, g.type, 'all', 8)
            .then((r) => ({ g, r }))
            .catch(() => ({ g, r: [] })),
        ),
      );
      if (!isCurrentTranscript()) return;

      const rowByShabad = detectRowsRef.current;
      results.forEach(({ g, r }) => {
        if (!r || !r.length) return;
        r.forEach((row, i) => {
          let sid = null;
          try {
            sid = row.Shabads[0].ShabadID;
          } catch (_) {
            sid = null;
          }
          if (sid == null) return;
          // Longer gram + higher rank in its result set => stronger evidence.
          const weight = g.w * ((r.length - i) / r.length) * scaleFor(sid);
          // Cap the tally so a long-running shabad can't build a lead so large it
          // becomes impossible to ever switch away from it.
          votes.set(sid, Math.min(VOTE_CAP, (votes.get(sid) || 0) + weight));
          if (!rowByShabad.has(sid)) {
            rowByShabad.set(sid, { verseId: row.ID, verse: row.Gurmukhi, shabadId: sid });
          }
        });
      });

      if (!votes.size && !shortJudge) {
        if (!(autopilotRef.current && phaseRef.current === 'following')) {
          // Hold the last shortlist across a few no-hit decodes (sung audio
          // often misses a decode) instead of flashing it away; only clear
          // after sustained silence so the user can watch the match build.
          const hold = nextEmptyStreak(emptyStreakRef.current, false, EMPTY_HOLD_DECODES);
          emptyStreakRef.current = hold.streak;
          if (hold.clear) {
            setCands([]);
            setDetail("Couldn't recognise that — keep singing, or tap a match below");
          } else {
            setDetail('Listening');
          }
        }
        return;
      }
      emptyStreakRef.current = 0;

      // Rank by accumulated votes. Confidence is the leader's SEPARATION from the
      // runner-up (best / (best + second)) — meaningful and reachable, unlike a
      // share of the whole ambiguous field. Candidate bars are shown relative to
      // the leader so the top guess reads as a full bar.
      const ranked = [...votes.entries()].sort((a, b) => b[1] - a[1]);
      const best = ranked.length ? ranked[0][1] : 0;
      let runnerUp = 1;
      if (DUP_AWARE_LOCK && autopilotRef.current && phaseRef.current === 'searching') {
        // A copy of the leader's text is the same candidate, not its rival.
        while (
          runnerUp < 3 &&
          ranked[runnerUp] &&
          // eslint-disable-next-line no-await-in-loop
          (await isSameGurbani(ranked[0][0], ranked[runnerUp][0]))
        )
          runnerUp += 1;
        if (!isCurrentTranscript()) return;
      }
      const second = ranked[runnerUp] ? ranked[runnerUp][1] : 0;
      const leaderId = ranked.length ? ranked[0][0] : null;
      const lead = best / (best + second || best);

      const shortlist = ranked.slice(0, DETECT_TOP_N).map(([sid, v]) => {
        const row = rowByShabad.get(sid) || {};
        return {
          shabadId: sid,
          verseId: row.verseId,
          verse: row.verse,
          display: row.verse ? readPangti(row.verse) : '',
          share: v / best,
        };
      });
      if (!shortJudge) publishRanks(shortlist);
      if (!(autopilotRef.current && phaseRef.current === 'following')) {
        boardRef.current.search({ ranked, rows: rowByShabad });
        publishBoard();
      }
      // Don't surface the detect shortlist while following — it's background
      // switch-detection, not something the presenter should see or tap.
      if (!(autopilotRef.current && phaseRef.current === 'following')) setCands(shortlist);

      const st = detectStableRef.current;
      if (shortJudge) {
        /* a short decode casts no first-letter vote: the leader count stays as it is */
      } else if (leaderId === st.id) st.count += 1;
      else {
        st.id = leaderId;
        st.count = 1;
      }
      // Nudge: with only a few letters the match is ambiguous — more sung words
      // narrow it down, and the shortlist is tappable in the meantime. While
      // already following (autopilot), stay quiet so detection running in the
      // background doesn't churn the "following — sing on" status.
      if (!(autopilotRef.current && phaseRef.current === 'following')) {
        if (lead >= AUTO_LOCK_CONF && best >= DETECT_MIN_EVIDENCE) {
          setDetail('Almost there, keep going');
        } else {
          setDetail('Keep going');
        }
      }

      const cand = shortlist[0];
      if ((!cand || !cand.verse) && !shortJudge) return;
      if (shortJudge && phaseRef.current !== 'following') return;

      if (autopilotRef.current) {
        // A lock/switch already committing? Let it finish before deciding again.
        if (lockingRef.current) return;

        if (phaseRef.current === 'searching') {
          // Paath evidence split across a Bani's shabads (Jaap): pool it.
          if (fl.length >= AP_LOCK_MIN_LETTERS) {
            const index = await getBaniIndex().catch(() => null);
            if (!isCurrentTranscript() || lockingRef.current) return;
            let pooled = index && poolPaathVotes(ranked, index);
            // First-letter grams of ordinary speech can pool onto a Bani (tonight's Fareed talk
            // pooled onto the Aarti and opened it): the full-text route must have seen a member
            // of that Bani recently, as it always does when the Bani is really being recited.
            if (pooled && !poolTextAgrees(pooled.bani, index, contextEvidenceRef.current))
              pooled = null;
            const ps = poolStableRef.current;
            if (!pooled) poolStableRef.current = { bani: null, count: 0 };
            else if (ps.bani === pooled.bani) ps.count += 1;
            else poolStableRef.current = { bani: pooled.bani, count: 1 };
            const row = pooled && rowByShabad.get(pooled.sid);
            if (
              row &&
              row.verse &&
              poolStableRef.current.count >= perSearchStable(PAATH_POOL_STABLE, scale)
            ) {
              poolStableRef.current = { bani: null, count: 0 };
              lockRouteRef.current = 'pool'; // bench trace only
              autopilotLock({
                shabadId: pooled.sid,
                verseId: row.verseId,
                verse: row.verse,
                poolBani: pooled.bani,
              });
              return;
            }
          }
          // Text-led first lock (TEXT_LOCK_K): the full-text route alone, held over K of M decodes.
          if (TEXT_LOCK_K > 0) {
            const tops = await searchCanonicalText(text, 1, abort.signal);
            if (!isCurrentTranscript() || lockingRef.current || phaseRef.current !== 'searching')
              return;
            const top = tops && tops[0];
            const tl = textLockRef.current;
            // A PAATH_POOL_BANIS Bani (Jaap) spreads over many shabads: count its lines as one key.
            let key = top ? `s${top.shabadId}` : null;
            if (top && TEXT_LOCK_BANI > 0) {
              const bIndex = await getBaniIndex().catch(() => null);
              if (!isCurrentTranscript() || lockingRef.current || phaseRef.current !== 'searching')
                return;
              const b =
                bIndex && !PAATH_SKIP_SHABADS.has(top.shabadId)
                  ? (bIndex.byShabad.get(top.shabadId) || [])
                      .map((x) => x.bani)
                      .find((x) => PAATH_POOL_BANIS.includes(x))
                  : undefined;
              if (b != null) key = `b${b}`;
            }
            tl.push(
              top
                ? {
                    key,
                    shabadId: top.shabadId,
                    verseId: top.verseId,
                    score: top.score,
                    words: heardForComparing(text).split(/\s+/).filter(Boolean),
                  }
                : null,
            );
            while (tl.length > TEXT_LOCK_M) tl.shift();
            if (top && top.score >= TEXT_LOCK_MIN) {
              const hits = tl.filter((x) => x && x.key === key && x.score >= TEXT_LOCK_MIN);
              const n = hits.length;
              // TEXT_LOCK_MIN_WORDS: the same short phrase heard again is one piece of evidence, not K
              // (GAB kh15: four words repeated for 8 s locked a Shabad the clip never sings).
              const distinct = new Set(hits.flatMap((x) => x.words || [])).size;
              if (n >= TEXT_LOCK_K && distinct >= TEXT_LOCK_MIN_WORDS && fragmentOk()) {
                let verse = null;
                try {
                  verse = await banidb.getVerse(top.shabadId, top.verseId);
                } catch (_) {
                  verse = null;
                }
                if (
                  !isCurrentTranscript() ||
                  lockingRef.current ||
                  phaseRef.current !== 'searching'
                )
                  return;
                if (verse) {
                  sessionLog.logEvent('text_lock', {
                    session: sessionIdRef.current,
                    shabadId: top.shabadId,
                    verseId: top.verseId,
                    n,
                  });
                  textLockRef.current = [];
                  lockRouteRef.current = 'textlock'; // bench trace only
                  autopilotLock({ shabadId: top.shabadId, verseId: top.verseId, verse });
                  return;
                }
              }
            }
          }
          // Plurality text lock (TEXT_PLURALITY_S): the Shabad most often rank-1 over the last few seconds.
          if (TEXT_PLURALITY_S > 0) {
            const ptops = await searchCanonicalText(text, 1, abort.signal);
            if (!isCurrentTranscript() || lockingRef.current || phaseRef.current !== 'searching')
              return;
            const pt = ptops && ptops[0];
            let pkey = pt ? `s${pt.shabadId}` : null;
            if (pt && TEXT_LOCK_BANI > 0) {
              const bIndex = await getBaniIndex().catch(() => null);
              if (!isCurrentTranscript() || lockingRef.current || phaseRef.current !== 'searching')
                return;
              const b =
                bIndex && !PAATH_SKIP_SHABADS.has(pt.shabadId)
                  ? (bIndex.byShabad.get(pt.shabadId) || [])
                      .map((x) => x.bani)
                      .find((x) => PAATH_POOL_BANIS.includes(x))
                  : undefined;
              if (b != null) pkey = `b${b}`;
            }
            const nowP = Date.now();
            const pa = pluralityAgeRef.current;
            if (!pa.last || nowP - pa.last > 5000) pa.start = nowP;
            pa.last = nowP;
            const pOldEnough =
              !(TEXT_PLURALITY_AGE_S > 0) || nowP - pa.start >= TEXT_PLURALITY_AGE_S * 1000;
            const pl = textPluralityRef.current;
            if (pt && pt.score >= TEXT_PLURALITY_MIN)
              pl.push({ t: nowP, key: pkey, shabadId: pt.shabadId, verseId: pt.verseId });
            while (pl.length && nowP - pl[0].t > TEXT_PLURALITY_S * 1000) pl.shift();
            const pCounts = new Map();
            pl.forEach((x) => pCounts.set(x.key, (pCounts.get(x.key) || 0) + 1));
            const pRanked = [...pCounts.entries()].sort((a, b) => b[1] - a[1]);
            if (pRanked.length) {
              const [pLeadKey, pN] = pRanked[0];
              const pSecond = pRanked.length > 1 ? pRanked[1][1] : 0;
              if (
                pOldEnough &&
                pN >= TEXT_PLURALITY_MIN_HITS &&
                pN - pSecond >= TEXT_PLURALITY_LEAD &&
                (!(TEXT_PLURALITY_RATIO > 0) || pN >= TEXT_PLURALITY_RATIO * pSecond) &&
                fragmentOk()
              ) {
                const pLast = [...pl].reverse().find((x) => x.key === pLeadKey);
                if (TEXT_PLURALITY_NO_POOL > 0) {
                  const gIndex = await getBaniIndex().catch(() => null);
                  if (
                    !isCurrentTranscript() ||
                    lockingRef.current ||
                    phaseRef.current !== 'searching'
                  )
                    return;
                  const inPool =
                    gIndex &&
                    (gIndex.byShabad.get(pLast.shabadId) || []).some((x) =>
                      PAATH_POOL_BANIS.includes(x.bani),
                    );
                  if (inPool) pLast.blocked = true;
                }
                if (!pLast.blocked && TEXT_PLURALITY_FIT > 0) {
                  const gProf = await loadShabadProfile(pLast.shabadId).catch(() => null);
                  if (
                    !isCurrentTranscript() ||
                    lockingRef.current ||
                    phaseRef.current !== 'searching'
                  )
                    return;
                  const fit = gProf
                    ? maxLineScore(
                        heardForComparing(text),
                        gProf.linesCompared,
                        SWITCH_CAND_MIN_LINE_CHARS,
                      )
                    : 0;
                  if (fit < TEXT_PLURALITY_FIT) pLast.blocked = true;
                }
              }
              if (
                pOldEnough &&
                pN >= TEXT_PLURALITY_MIN_HITS &&
                pN - pSecond >= TEXT_PLURALITY_LEAD &&
                (!(TEXT_PLURALITY_RATIO > 0) || pN >= TEXT_PLURALITY_RATIO * pSecond) &&
                fragmentOk() &&
                !([...pl].reverse().find((x) => x.key === pLeadKey) || {}).blocked
              ) {
                const pLast = [...pl].reverse().find((x) => x.key === pLeadKey);
                let verse = null;
                try {
                  verse = await banidb.getVerse(pLast.shabadId, pLast.verseId);
                } catch (_) {
                  verse = null;
                }
                if (
                  !isCurrentTranscript() ||
                  lockingRef.current ||
                  phaseRef.current !== 'searching'
                )
                  return;
                if (verse) {
                  sessionLog.logEvent('text_lock', {
                    session: sessionIdRef.current,
                    reason: 'plurality',
                    shabadId: pLast.shabadId,
                    verseId: pLast.verseId,
                    n: pN,
                    second: pSecond,
                  });
                  textPluralityRef.current = [];
                  lockRouteRef.current = 'plurality'; // bench trace only
                  autopilotLock({ shabadId: pLast.shabadId, verseId: pLast.verseId, verse });
                  return;
                }
              }
            }
          }
          // Require the unique full-text leader to agree with the first-letter
          // nominee. Ties and stale asynchronous answers cannot establish a lock.
          if (
            fl.length >= AP_LOCK_MIN_LETTERS &&
            lead >= AUTO_LOCK_CONF &&
            best >= DETECT_MIN_EVIDENCE &&
            st.count >= perSearchStable(AP_LOCK_STABLE, scaleFor(leaderId))
          ) {
            let leaders = await searchCanonicalText(text, 2 + DUP_AWARE_LOCK, abort.signal);
            if (DUP_AWARE_LOCK) leaders = await distinctLeaders(leaders, 2);
            if (
              DUP_AWARE_LOCK &&
              leaders?.[0] &&
              leaders[0].shabadId !== cand.shabadId &&
              (await isSameGurbani(leaders[0].shabadId, cand.shabadId))
            )
              // (its verse ID is the other copy's: not one of this Shabad's pangtis)
              leaders = [
                { ...leaders[0], shabadId: cand.shabadId, verseId: null },
                ...leaders.slice(1),
              ];
            if (
              !isCurrentTranscript() ||
              lockingRef.current ||
              detectStableRef.current.id !== cand.shabadId ||
              detectStableRef.current.count < AP_LOCK_STABLE
            )
              return;
            if (!leaders) {
              setDetail('Search is not available right now. Press Stop and try again.');
              return;
            }
            if (
              leaders[0]?.shabadId !== cand.shabadId ||
              (leaders[1] && leaders[0].score - leaders[1].score < AP_LOCK_TEXT_MARGIN)
            )
              return;
            lockRouteRef.current = 'find'; // bench trace only
            autopilotLock({ ...cand, heardVerseId: leaders[0].verseId });
          }
          return;
        }

        // FOLLOWING: judge a switch ACOUSTICALLY, from TWO proposers. The vote
        // detector proposes the loudest different shabad it sees; the backstop
        // proposes whichever shabad's LINES best match the recent audio (it
        // catches sung shabads the first-letter vote never surfaces — the
        // measured starvation case). Each contender is scored against the
        // current shabad's lines; only a clear, sustained acoustic win commits
        // the switch — this is what makes it both switch reliably and not
        // chase similar-worded lines.
        const textCandidates = await searchCanonicalText(text, BACKSTOP_TOP_N + 1, abort.signal);
        if (!isCurrentTranscript() || lockingRef.current) return;
        if (!textCandidates) {
          setDetail('Search is not available right now. Press Stop and try again.');
          return;
        }
        const curId = currentShabadIdRef.current;
        // Aarti mode / SWITCH_SPAN_BANI 0: is the screen inside a medley Bani (see SWITCH_SPAN_BANI_IDS)?
        let inMedley = false;
        let medleyNext = null; // AARTI_NEXT: the next pieces in the Bani's own order
        let medleyIx = null; // AARTI_EXIT_GUARD: the Bani index, to tell pieces from other Shabads
        if ((!SWITCH_SPAN_BANI || AARTI_NO_SEEK || AARTI_NEXT > 0) && curId != null) {
          if (SWITCH_SPAN_BANI_IDS.includes(baniIdOf(curId))) {
            spanBaniAtRef.current = Date.now();
            inMedley = true;
            if (AARTI_EXIT_GUARD) {
              medleyIx = await getBaniIndex().catch(() => null);
              if (!isCurrentTranscript() || lockingRef.current) return;
            }
          } else {
            const spanIx = await getBaniIndex().catch(() => null);
            if (!isCurrentTranscript() || lockingRef.current) return;
            medleyIx = spanIx;
            const own = ((spanIx && spanIx.byShabad.get(curId)) || []).filter((x) =>
              SWITCH_SPAN_BANI_IDS.includes(x.bani),
            );
            inMedley =
              own.length > 0 ||
              Date.now() - spanBaniAtRef.current <= SWITCH_SPAN_BANI_AFTER_S * 1000;
            if (AARTI_NEXT > 0 && own.length) {
              medleyNext = new Set();
              own.forEach((x) =>
                ((spanIx.banis && spanIx.banis[x.bani]) || [])
                  .slice(x.pos + 1, x.pos + 1 + AARTI_NEXT)
                  .forEach((sid) => medleyNext.add(sid)),
              );
            }
          }
        }
        let asaNear = false;
        if (SWITCH_SPAN_ASA > 0 && curId != null) {
          if (baniIdOf(curId) === SWITCH_SPAN_ASA_BANI) spanAsaAtRef.current = Date.now();
          // 3 (Dec 3 2026): only while Asa Di Vaar itself is on screen (no 60 s after-window, no young thresholds), so a
          // Shabad opened from the Vaar keeps the span rule's protection.
          asaNear =
            SWITCH_SPAN_ASA === 3
              ? baniIdOf(curId) === SWITCH_SPAN_ASA_BANI
              : Date.now() - spanAsaAtRef.current <= SWITCH_SPAN_BANI_AFTER_S * 1000;
        }
        const spanExempt = (!SWITCH_SPAN_BANI && inMedley) || asaNear;
        const tiedLeaderIds = new Set();
        if (
          textCandidates.length > 1 &&
          Math.abs(textCandidates[0].score - textCandidates[1].score) < 1e-9
        ) {
          const tied = textCandidates.filter(
            (candidate) => Math.abs(candidate.score - textCandidates[0].score) < 1e-9,
          );
          // The same Gurbani stored twice (Aarti's "Gagan mai thaal" in Dhanasari and in
          // Sohila, Rehras's "So dar" and its Asa original) ties exactly on EVERY decode, and
          // a tie is never confirmed: the switch judge zeroed both copies' wins each decode,
          // so a sangat singing the Aarti after a Shabad (or the Rehras after a Shabad) was
          // never followed, however well it matched (Oct 13 user test: 75-95% for 20 s, no
          // switch). Copies are one candidate, not an ambiguity: judged like any other.
          // Only a tie between DIFFERENT shabads (a shared line) still vetoes them all.
          const copies = tied.every(
            (candidate) => candidate === tied[0] || knownSame(tied[0].shabadId, candidate.shabadId),
          );
          if (!copies) {
            tied.forEach((candidate) => {
              tiedLeaderIds.add(candidate.shabadId);
              bsWinsRef.current.delete(candidate.shabadId);
            });
          }
        }
        const hypFull = heardForComparing(text).slice(-SWITCH_HYP_SLICE); // recent decoded audio
        // Current shabad scored from the cursor, candidates scored across all
        // their lines (a new shabad may be entered anywhere, usually its start).
        const sCurWindow = cursorLineScore(
          hypFull,
          curLinesComparedRef.current,
          curCursorRef.current,
          CUR_SCORE_BACK,
          CUR_SCORE_AHEAD,
        );
        // Defense against false switches on long kirtan: before a candidate can
        // out-score the current shabad, the current shabad is also judged across
        // ALL its lines (the rahao lives outside the cursor window when it is
        // re-sung) and with word order ignored (kirtan rotates phrases). The
        // candidate keeps its own scoring; only the bar it must clear is honest.
        const heardWords = tokenize(text).map(heardForComparing).filter(Boolean);
        let curLinesAll = curLinesComparedRef.current;
        let curWordsAll = curWordsComparedRef.current;
        if (baniIdOf(curId) != null && curCursorRef.current != null && curLinesAll) {
          const from = Math.max(0, curCursorRef.current - BANI_CUR_SPAN);
          const to = curCursorRef.current + BANI_CUR_SPAN + 1;
          curLinesAll = curLinesAll.slice(from, to);
          curWordsAll = (curWordsAll || []).slice(from, to);
        }
        const sCurAll = Math.max(
          maxLineScore(hypFull, curLinesAll, SWITCH_CAND_MIN_LINE_CHARS),
          orderFreeLineScore(heardWords, curWordsAll, SWITCH_CAND_MIN_LINE_CHARS),
        );
        const sCurFull = Math.max(sCurWindow, sCurAll);
        // Lost-follower demotion (LOST_DEMOTE_S): the follower has not moved on for a while.
        const lostDemoted =
          LOST_DEMOTE_S > 0 &&
          (Date.now() - (ngRef.current.lastProgress || 0)) / 1000 > LOST_DEMOTE_S;
        let unheardYoung = false;
        if (
          SWITCH_UNHEARD_YOUNG_S > 0 &&
          baniIdOf(curId) == null &&
          !(
            SWITCH_UNHEARD_YOUNG_SIMRAN_S > 0 &&
            Date.now() - (ngRef.current.simranLastAt || 0) <= SWITCH_UNHEARD_YOUNG_SIMRAN_S * 1000
          )
        ) {
          const ngU = ngRef.current;
          const sinceFitU = Math.max(ngU.lastFit || 0, curSinceRef.current || 0);
          unheardYoung =
            (ngU.hops || []).filter((h) => h.t > sinceFitU).length * AP_REC_HOP_S >=
            SWITCH_UNHEARD_YOUNG_S;
        }
        const swYoung =
          (SWITCH_YOUNG_S > 0 &&
            Date.now() - curSinceRef.current < SWITCH_YOUNG_S * 1000 &&
            (SWITCH_YOUNG_BANI > 0 || baniIdOf(curId) == null)) ||
          (SWITCH_SPAN_ASA === 2 && asaNear) ||
          unheardYoung;
        const swMin = swYoung ? SWITCH_YOUNG_ACOUSTIC_MIN : SWITCH_ACOUSTIC_MIN;
        const swMargin = swYoung ? SWITCH_YOUNG_ACOUSTIC_MARGIN : SWITCH_ACOUSTIC_MARGIN;
        let spanUnheard = false;
        if (SWITCH_SPAN_UNHEARD_S > 0) {
          const ngS = ngRef.current;
          const sinceFit = Math.max(ngS.lastFit || 0, curSinceRef.current || 0);
          spanUnheard =
            (ngS.hops || []).filter((h) => h.t > sinceFit).length * AP_REC_HOP_S >=
            SWITCH_SPAN_UNHEARD_S;
        }
        const acousticCfg = {
          min: swMin,
          margin: lostDemoted ? swMargin / 2 : swMargin,
          strongMin: lostDemoted ? 0 : swYoung ? SWITCH_YOUNG_STRONG_MIN : SWITCH_STRONG_MIN,
          strongMargin: lostDemoted ? 0 : SWITCH_STRONG_MARGIN,
          hypLen: hypFull.length,
          hypMin: SWITCH_HYP_MIN,
          softHold: SWITCH_SOFT_HOLD,
        };
        let kfFlipTop = null; // PANKTI_SHARED_HOLD: { id, margin } of the heard line over all Gurbani
        if (PANKTI_SHARED_HOLD > 0) {
          const ctl = new AbortController();
          let fl0 = await searchCanonicalText(text, 4, ctl.signal);
          if (fl0 && DUP_AWARE_LOCK) fl0 = await distinctLeaders(fl0, 2);
          if (!isCurrentTranscript() || lockingRef.current) return;
          kfFlipTop = fl0?.[0]
            ? { id: fl0[0].shabadId, margin: fl0[0].score - (fl0[1]?.score || 0) }
            : { id: null, margin: 0 };
        }
        if (BANI_LEAVE_BANI > 0 && baniLeaveRef.current.fire && !lockingRef.current) {
          const f = baniLeaveRef.current.fire;
          baniLeaveRef.current.fire = null;
          if (baniIdOf(curId) === BANI_LEAVE_BANI) {
            let verse = null;
            try {
              verse = await banidb.getVerse(f.shabadId, f.verseId);
            } catch (_) {
              verse = null;
            }
            if (!isCurrentTranscript() || lockingRef.current) return;
            if (verse) {
              baniLeaveRef.current.win = [];
              lockRouteRef.current = 'bani-leave'; // bench trace only
              autopilotLock({ shabadId: f.shabadId, verseId: f.verseId, verse });
              return;
            }
          }
        }
        // Nobody answers "Still following along?": a new Shabad needs a little more evidence. Not an Akhand
        // Paath, which goes on to the next Shabad all the time.
        const unwatchedExtra = paathSeqRef.current.on ? 0 : presence.extraWins();
        // The Salok that follows Anand Sahib (baniLength.js): one win fewer, and no span rule.
        const afterBani = nextAfterBani(
          baniIdOf(curId),
          curCursorRef.current,
          (curLinesComparedRef.current || []).length,
        );
        const stepSlot = (slot, sCand, lineIdx = -1) => {
          // Suppress confirmation only for identities in the tied leader set.
          const vetoed =
            !!(vetoRef.current && vetoRef.current.id === slot.shabadId) ||
            !!(curBaniShabadsRef.current && curBaniShabadsRef.current.has(slot.shabadId)) ||
            // Another copy of the same Gurbani is not a new shabad: same words on screen.
            knownSame(curId, slot.shabadId);
          if (tiedLeaderIds.has(slot.shabadId) || vetoed) {
            slot.wins = 0; // eslint-disable-line no-param-reassign
            slot.lastScore = sCand; // eslint-disable-line no-param-reassign
            slot.bestScore = Math.max(slot.bestScore || 0, sCand); // eslint-disable-line no-param-reassign
            return false;
          }
          const step = nextSwitchWins(slot.wins, sCand, sCurFull, acousticCfg);
          if (SWITCH_WIN_WINDOW > 0 && !step.held) {
            // Count this candidate's wins over the window, kept while other candidates lead.
            const nowMs = Date.now();
            const h = (winHistRef.current.get(slot.shabadId) || []).filter(
              (t) => nowMs - t <= SWITCH_WIN_WINDOW * 1000,
            );
            if (step.wins > slot.wins && h[h.length - 1] !== nowMs) {
              h.push(nowMs);
              if (step.decisive) h.push(nowMs);
            }
            winHistRef.current.set(slot.shabadId, h);
            step.wins = h.length;
          }
          if (
            kfFlipTop &&
            step.wins > slot.wins &&
            !(
              (kfFlipTop.id === slot.shabadId || knownSame(kfFlipTop.id, slot.shabadId)) &&
              kfFlipTop.margin >= PC_SHARED_HOLD_MARGIN
            )
          ) {
            slot.lastScore = sCand; // eslint-disable-line no-param-reassign
            return slot.wins >= SWITCH_CONFIRM + unwatchedExtra; // a shared line: hold the count
          }
          slot.wins = step.wins; // eslint-disable-line no-param-reassign
          const isNextPiece =
            !!(medleyNext && medleyNext.has(slot.shabadId)) || afterBani === slot.shabadId;
          // Span rule: track this candidate's winning pangtis; true = hold a commit that all came from one line.
          const spanBlocks = (wantCommit) => {
            if (!step.held) slot.spanHeld = false; // eslint-disable-line no-param-reassign
            if (SWITCH_SPAN_S <= 0 || step.held || swYoung) return false;
            if (spanUnheard) return false;
            if (isNextPiece) return false;
            if (!SWITCH_SPAN_PAATH_SEQ && paathSeqRef.current && paathSeqRef.current.on)
              return false;
            if (SWITCH_SPAN_SEQ_NEXT_VERSES > 0 && typeof slot.verseId === 'number') {
              const cv = (curProfileRef.current && curProfileRef.current.verses) || [];
              const lastV = cv.length ? cv[cv.length - 1].verseId : null;
              if (
                typeof lastV === 'number' &&
                slot.verseId > lastV &&
                slot.verseId - lastV <= SWITCH_SPAN_SEQ_NEXT_VERSES
              )
                return false;
            }
            if (
              spanExempt &&
              !(
                AARTI_EXIT_GUARD &&
                !((medleyIx && medleyIx.byShabad.get(slot.shabadId)) || []).some((x) =>
                  SWITCH_SPAN_BANI_IDS.includes(x.bani),
                )
              )
            )
              return false;
            const nowMs = Date.now();
            let w = spanRef.current.get(slot.shabadId) || [];
            if (step.wins > 0 && sCand >= acousticCfg.min && lineIdx >= 0)
              w.push({ t: nowMs, line: lineIdx });
            if (step.wins === 0) w = [];
            w = w.filter((x) => nowMs - x.t <= Math.max(60, SWITCH_SPAN_S * 4) * 1000);
            spanRef.current.set(slot.shabadId, w);
            if (!wantCommit) return false;
            const lines = new Set(w.map((x) => x.line)).size;
            const span = w.length ? (nowMs - w[0].t) / 1000 : 0;
            if (lines >= SWITCH_SPAN_LINES || span >= SWITCH_SPAN_S) return false;
            slot.wins = Math.min(slot.wins, SWITCH_CONFIRM - 1); // eslint-disable-line no-param-reassign
            slot.spanHeld = true; // eslint-disable-line no-param-reassign
            return true;
          };
          if (SWITCH_EVID_HALF_S > 0 && !step.held) {
            // Evidence decay: this candidate's own running score decides the commit.
            const nowMs = Date.now();
            const ev = evidRef.current.get(slot.shabadId) || { score: 0, t: nowMs };
            let e = ev.score * 0.5 ** ((nowMs - ev.t) / 1000 / SWITCH_EVID_HALF_S);
            e += sCand >= acousticCfg.min ? sCand - sCurFull - SWITCH_EVID_OFFSET : -0.05;
            evidRef.current.set(slot.shabadId, { score: e, t: nowMs });
            slot.lastScore = sCand; // eslint-disable-line no-param-reassign
            slot.bestScore = Math.max(slot.bestScore || 0, sCand); // eslint-disable-line no-param-reassign
            slot.wins = Math.min(slot.wins, SWITCH_CONFIRM - 1); // eslint-disable-line no-param-reassign
            if (spanBlocks(e >= SWITCH_EVID_TH)) return false;
            if (e < SWITCH_EVID_TH) return false;
            if (!fragmentOk()) return false;
            slot.wins = SWITCH_CONFIRM; // eslint-disable-line no-param-reassign
            return true;
          }
          // Held decodes judged nothing — keep showing the last judged score.
          if (!step.held) {
            slot.lastScore = sCand; // eslint-disable-line no-param-reassign
            slot.bestScore = Math.max(slot.bestScore || 0, sCand); // eslint-disable-line no-param-reassign
          }
          const needed = switchConfirmNeeded(
            {
              isBani: BANI_END_EXIT_BANIS.has(Number(baniIdOf(curId))),
              cursor: curCursorRef.current,
              nLines: (curLinesComparedRef.current || []).length,
              decisive: step.decisive,
            },
            BANI_END_EXIT,
            SWITCH_CONFIRM,
          );
          const fragHit =
            PANKTI_FRAGMENT_CONFIRM > 0 && PC_FRAGMENT_ASSIST_S > 0
              ? fragRef.current.recent.get(slot.shabadId)
              : null;
          let assisted = !!fragHit && Date.now() - fragHit.at <= PC_FRAGMENT_ASSIST_S * 1000;
          if (
            assisted &&
            PC_FRAGMENT_ASSIST_MIN_LETTERS > 0 &&
            (fragHit.len || 0) < PC_FRAGMENT_ASSIST_MIN_LETTERS
          )
            assisted = false;
          if (
            assisted &&
            PC_FRAGMENT_COOLDOWN_S > 0 &&
            Date.now() - fragRef.current.since < PC_FRAGMENT_COOLDOWN_S * 1000
          )
            assisted = false;
          const bar =
            (assisted ? Math.max(1, needed - 1) : needed) + (isNextPiece ? 0 : unwatchedExtra);
          const commit = slot.wins >= (isNextPiece ? Math.max(1, bar - AARTI_NEXT_EASE) : bar);
          if (spanBlocks(commit)) return false;
          return commit;
        };
        const decaySlot = (slot) => {
          slot.wins = Math.max(0, slot.wins - 1); // eslint-disable-line no-param-reassign
          return slot.wins === 0;
        };

        // --- Slot 1: the vote detector's loudest DIFFERENT shabad. ---
        const top2 = lostDemoted
          ? textCandidates.filter((r) => r.shabadId !== curId).slice(0, 2)
          : [];
        let contender = ranked.find(
          ([sid, v]) =>
            sid !== curId && (v >= SWITCH_CAND_MIN_VOTES || top2.some((r) => r.shabadId === sid)),
        );
        let demotedRow = null;
        if (!contender && top2.length) {
          // Demoted: the retrieval top-2 are judged without votes (the verse is fetched once).
          const keep =
            switchCandRef.current &&
            top2.find((r) => r.shabadId === switchCandRef.current.shabadId);
          const pick = keep || top2[0];
          contender = [pick.shabadId, 0];
          if (!rowByShabad.has(pick.shabadId)) {
            const prevSc = switchCandRef.current;
            demotedRow = {
              verseId: pick.verseId,
              verse: prevSc && prevSc.shabadId === pick.shabadId ? prevSc.verse : null,
            };
            if (!demotedRow.verse) {
              banidb
                .getVerse(pick.shabadId, pick.verseId)
                .then((gv) => {
                  const scv = switchCandRef.current;
                  if (scv && scv.shabadId === pick.shabadId && !scv.verse) scv.verse = gv;
                })
                .catch(() => {});
            }
          }
        }
        if (!contender) {
          // Nothing else looks plausible — wind down any in-flight evaluation.
          const scNone = switchCandRef.current;
          if (scNone && decaySlot(scNone)) switchCandRef.current = null;
        } else {
          const contId = contender[0];
          const row = demotedRow || rowByShabad.get(contId);
          if (!row || (!row.verse && row !== demotedRow)) {
            // Corrupt vote payload: slot 1 sits this decode out, the backstop
            // below still runs.
            const scSkip = switchCandRef.current;
            if (scSkip && decaySlot(scSkip)) switchCandRef.current = null;
          } else {
            let sc = switchCandRef.current;
            if (!sc || sc.shabadId !== contId) {
              // New contender: kick off an async load of its lines; score next decode.
              sc = {
                shabadId: contId,
                verseId: row.verseId,
                verse: row.verse,
                linesCompared: null,
                wins: 0,
              };
              switchCandRef.current = sc;
              loadShabadProfile(contId)
                .then((p) => {
                  if (switchCandRef.current === sc) sc.linesCompared = p.linesCompared;
                })
                .catch(() => {
                  if (switchCandRef.current === sc) switchCandRef.current = null;
                });
            } else if (sc.linesCompared) {
              const sCand = maxLineScore(hypFull, sc.linesCompared, SWITCH_CAND_MIN_LINE_CHARS);
              const li =
                SWITCH_SPAN_S > 0
                  ? bestLineMatch(hypFull, sc.linesCompared, SWITCH_CAND_MIN_LINE_CHARS).index
                  : -1;
              sc.committed = stepSlot(sc, sCand, li);
            }
          }
        }

        // --- Slot 2: rescore full-text survivors against canonical lines.
        let bs = backstopRef.current;
        {
          const screened = textCandidates
            .filter((row) => row.shabadId !== curId)
            .slice(0, BACKSTOP_TOP_N)
            .map((row) => ({ id: row.shabadId, overlap: row.score }));
          const inScreen = new Set(screened.map((e) => e.id));
          if (bs && !inScreen.has(bs.shabadId)) {
            // Incumbent left the field: bank its wins (screen membership
            // flaps decode-to-decode on sung audio) and release the slot.
            bsWinsRef.current.set(bs.shabadId, bs.wins);
            bs = null;
            backstopRef.current = null;
          }
          // Decay banked wins for shabads out of the field (mirrors the
          // vote tally's fade so a stale leader can't haunt us).
          bsWinsRef.current.forEach((w, id) => {
            if (id !== (bs && bs.shabadId) && !inScreen.has(id)) {
              if (w <= 1) bsWinsRef.current.delete(id);
              else bsWinsRef.current.set(id, w - 1);
            }
          });
          if (!bs) {
            // A free slot must reconsider newly loaded profiles even when
            // the first retrieved ID and candidate count have not changed.
            const screenKey = screened.length ? `${screened[0].id}:${screened.length}` : '';
            if (screenKey) {
              bsAdoptKeyRef.current = screenKey;
              let top = null;
              screened.forEach(({ id }) => {
                const prof = lineCacheRef.current.get(id);
                if (prof && prof.linesCompared) {
                  const m = bestLineMatch(hypFull, prof.linesCompared, SWITCH_CAND_MIN_LINE_CHARS);
                  if (m.index >= 0 && (!top || m.s > top.m.s)) top = { id, prof, m };
                }
              });
              if (top) {
                const v = top.prof.verses[top.m.index] || {};
                bs = {
                  shabadId: top.id,
                  verseId: v.verseId,
                  verse: null, // ascii verse fetched once, at commit
                  display: top.prof.displayLines[top.m.index] || '',
                  linesCompared: top.prof.linesCompared,
                  // Keep matching lines and their canonical identities together
                  // while the shared cache can evict/reload this profile.
                  profile: top.prof,
                  wins: bsWinsRef.current.get(top.id) || 0,
                };
                backstopRef.current = bs;
                if (v.verseId) {
                  banidb
                    .getVerse(top.id, v.verseId)
                    .then((gv) => {
                      if (backstopRef.current === bs) bs.verse = gv;
                    })
                    .catch(() => {});
                }
              }
            }
          }
          // Kick off line loads for the top uncached survivors (bounded), and
          // cap the cache (insertion-ordered Map: oldest first).
          screened
            .filter(({ id }) => !lineCacheRef.current.has(id))
            .slice(0, BACKSTOP_MAX_LOADS)
            .forEach(({ id }) => {
              if (lineCacheRef.current.size >= BACKSTOP_CACHE_MAX) {
                const oldest = lineCacheRef.current.keys().next();
                if (!oldest.done) lineCacheRef.current.delete(oldest.value);
              }
              const cache = lineCacheRef.current;
              const pendingProfile = {}; // identity survives eviction/reload races
              cache.set(id, pendingProfile);
              loadShabadProfile(id)
                .then((q) => {
                  if (
                    session === sessionRef.current &&
                    cache === lineCacheRef.current &&
                    cache.get(id) === pendingProfile
                  )
                    cache.set(id, q);
                })
                .catch(() => {
                  if (cache.get(id) === pendingProfile) cache.delete(id);
                });
            });
          if (bs && bs.linesCompared) {
            const m = bestLineMatch(hypFull, bs.linesCompared, SWITCH_CAND_MIN_LINE_CHARS);
            if (m.index >= 0) {
              const prof = bs.profile;
              const v = prof.verses[m.index] || {};
              if (v.verseId) {
                bs.verseId = v.verseId;
                bs.display = prof.displayLines[m.index] || '';
              }
              bs.committed = stepSlot(bs, m.s, m.index);
              bsWinsRef.current.set(bs.shabadId, bs.wins);
            } else if (decaySlot(bs)) {
              bsWinsRef.current.delete(bs.shabadId);
              backstopRef.current = null;
              bs = null;
            }
          }
        }

        // --- Return slot: the shabad we just left, judged in its own slot. ---
        {
          const prev = prevShabadRef.current;
          if (
            prev &&
            prev.id !== curId &&
            !knownSame(prev.id, curId) &&
            prev.profile &&
            prev.profile.linesCompared
          ) {
            if (Date.now() - prev.leftAt > RETURN_WINDOW_S * 1000) {
              prevShabadRef.current = null;
              returnSlotRef.current = null;
            } else {
              let rs = returnSlotRef.current;
              if (!rs || rs.shabadId !== prev.id) {
                rs = { shabadId: prev.id, wins: 0, index: -1, lastScore: null };
                returnSlotRef.current = rs;
              }
              const m = bestLineMatch(
                hypFull,
                prev.profile.linesCompared,
                SWITCH_CAND_MIN_LINE_CHARS,
              );
              if (m.index >= 0) {
                const step = nextSwitchWins(rs.wins, m.s, sCurFull, acousticCfg);
                const kfShared =
                  kfFlipTop &&
                  baniIdOf(prev.id) == null &&
                  step.wins > rs.wins &&
                  !(
                    (kfFlipTop.id === prev.id || knownSame(kfFlipTop.id, prev.id)) &&
                    kfFlipTop.margin >= PC_SHARED_HOLD_MARGIN
                  );
                if (!kfShared) rs.wins = step.wins;
                if (!step.held) {
                  rs.lastScore = m.s;
                  rs.index = m.index;
                }
              } else rs.wins = Math.max(0, rs.wins - 1);
              if (rs.wins >= RETURN_CONFIRM && rs.index >= 0 && !lockingRef.current) {
                const v = prev.profile.verses[rs.index] || {};
                let verse = null;
                try {
                  if (baniIdOf(prev.id) != null) {
                    verse = (prev.profile.rawLines || [])[rs.index] || null;
                  } else {
                    verse = v.verseId ? await banidb.getVerse(prev.id, v.verseId) : null;
                  }
                } catch (_) {
                  verse = null;
                }
                if (!isCurrentTranscript() || lockingRef.current || returnSlotRef.current !== rs)
                  return;
                if (verse) {
                  returnSlotRef.current = null;
                  lockRouteRef.current = 'return'; // bench trace only
                  autopilotLock({ shabadId: prev.id, verseId: v.verseId, verse });
                  return;
                }
              }
            }
          } else if (returnSlotRef.current) returnSlotRef.current = null;
        }

        // --- Panel feed: every candidate the judge scored this decode. ---
        {
          if (vetoRef.current && Date.now() >= vetoRef.current.until) vetoRef.current = null;
          const live = [];
          const sc = switchCandRef.current;
          const bsl = backstopRef.current;
          const rsl = returnSlotRef.current;
          const prevS = prevShabadRef.current;
          if (sc && sc.lastScore != null) {
            live.push({
              shabadId: sc.shabadId,
              verseId: sc.verseId,
              line: readPangti(sc.verse),
              score: sc.lastScore,
              wins: sc.wins,
              needed: SWITCH_CONFIRM,
              kind: 'vote',
            });
          }
          if (bsl && bsl.lastScore != null && !live.some((x) => x.shabadId === bsl.shabadId)) {
            live.push({
              shabadId: bsl.shabadId,
              verseId: bsl.verseId,
              line: bsl.display || '',
              score: bsl.lastScore,
              wins: bsl.wins,
              needed: SWITCH_CONFIRM,
              kind: 'acoustic',
            });
          }
          if (
            rsl &&
            prevS &&
            rsl.shabadId === prevS.id &&
            rsl.lastScore != null &&
            !live.some((x) => x.shabadId === rsl.shabadId)
          ) {
            const lines = (prevS.profile && prevS.profile.displayLines) || [];
            live.push({
              shabadId: rsl.shabadId,
              verseId: ((prevS.profile && prevS.profile.verses[rsl.index]) || {}).verseId,
              line: lines[rsl.index] || '',
              score: rsl.lastScore,
              wins: rsl.wins,
              needed: RETURN_CONFIRM,
              kind: 'return',
            });
          }
          if (curBaniShabadsRef.current) {
            for (let i = live.length - 1; i >= 0; i -= 1) {
              if (curBaniShabadsRef.current.has(live[i].shabadId)) live.splice(i, 1);
            }
          }
          live.sort((a, b) => b.wins - a.wins || b.score - a.score);
          // Board: every decode, the current Shabad's score and every challenger's score.
          if (hypFull.length >= SWITCH_HYP_MIN) {
            boardRef.current.follow({
              now: Date.now(),
              cur: currentShabadIdRef.current,
              sCur: sCurFull,
              cands: live,
            });
            noteBeat(sCurFull);
          } else boardRef.current.hold(Date.now());
          publishBoard();
          // Gate for the panel: only candidates that clear the judge's own
          // minimum match (the bar a win needs), and nothing at all while the
          // heard fragment is too thin to judge (silence, a breath, a pause) —
          // so the list is empty when nobody is singing and never shows junk.
          const speaking = hypFull.length >= SWITCH_HYP_MIN;
          const next = speaking
            ? live.filter((x) => x.score >= SWITCH_ACOUSTIC_MIN).slice(0, 3)
            : [];
          // The Shabad in the change card is listed there, not among the candidates.
          {
            const top = next
              .filter((x) => x.shabadId !== currentShabadIdRef.current)
              .reduce((m, c) => (!m || c.wins > m.wins ? c : m), null);
            liveLeadRef.current = top && top.wins >= 1 ? top.shabadId : null;
            liveLeadItemRef.current =
              top && top.wins >= 1 ? { ...top, sCur: sCurFull, at: Date.now() } : null;
          }
        }

        // --- Finish: commits first, then one shared UI from the leader. ---
        const vote = switchCandRef.current;
        const bgp = backstopRef.current;
        // A committed Shabad below NG_HOLD_EXIT_SCORE ends the hold only when the same Shabad
        // is committed again NG_READ_AGAIN_MS later (one quoted pangti is not;
        // a Hukamnama read aloud goes on pangti after pangti).
        // (per Shabad, and only within a minute of the first strong match)
        const readAgain = (slot) => {
          const ng = ngRef.current;
          const now = Date.now();
          if (!ng.strongSeen) ng.strongSeen = {};
          const first = ng.strongSeen[slot.shabadId];
          if (first && now - first >= NG_READ_AGAIN_MS && now - first <= 60000) {
            ng.strongSeen = null;
            return true;
          }
          if (!first || now - first > 60000) ng.strongSeen[slot.shabadId] = now;
          return false;
        };
        const talkHold = (slot) => {
          if (!slot || !slot.committed) return false;
          if (ngArdasMarker(slot)) return false; // the lock gate turns it into the Ardas hold
          const slotBest = Math.max(slot.lastScore || 0, slot.bestScore || 0);
          const ngh = ngRef.current.hold;
          if (ngh) {
            // The Ardas itself matched strongly (the sangat reciting the pauri, or the Vaar
            // beyond it) is never a reading that ends the hold: that opened the Vaar on the
            // projector for a moment mid-Ardas (the flicker).
            if (ngArdasShabad(slot.shabadId)) return true;
            if (Date.now() - ngh.since < NG_ARDAS_MIN_MS) return true;
            // After the Ardas: the Hukamnama read out, or kirtan. The judge has committed to
            // this Shabad (its usual bar); a clear match, or the same Shabad committed again a
            // little later, ends the hold and the lock goes through.
            if (
              ngh.kind === 'ardas' && !ardasEnded(ngRef.current)
                ? endsArdas(ngRef.current, slot, Date.now())
                : slotBest >= NG_HOLD_EXIT_SCORE || readAgain(slot)
            ) {
              ngSetHold(null);
              return false;
            }
            return true; // held: dropped (the lock gate logs it)
          }
          return false;
        };
        const waheguruLine = (verse) => {
          const ws = tokenize(anvaad.unicode(verse || '')); // whole words only (no dandas / numerals)
          if (!ws.length) return false;
          // owner rule 2b: the pangti word is compared exactly as written (no fuzzy match on the Gurbani side)
          return ws.filter((w) => w === 'ਵਾਹਿਗੁਰੂ').length / ws.length >= 0.5;
        };
        const simranHold = (slot) =>
          !!slot &&
          !!slot.committed &&
          ((SWITCH_SKIP_SIMRAN > 0 && simranHeard(ngRef.current.simran, Date.now())) ||
            (SWITCH_WAHEGURU_LINE_HOLD_S > 0 &&
              Date.now() - (ngRef.current.simranLastAt || 0) <=
                SWITCH_WAHEGURU_LINE_HOLD_S * 1000 &&
              waheguruLine(slot.verse)));
        const heldVote = talkHold(vote) || simranHold(vote);
        if (heldVote) switchCandRef.current = null;
        else if (vote && vote.committed && !lockingRef.current) {
          lockRouteRef.current = 'judge-vote'; // bench trace only
          autopilotLock({ shabadId: vote.shabadId, verseId: vote.verseId, verse: vote.verse });
          return;
        }
        const heldBackstop = talkHold(bgp) || simranHold(bgp);
        if (heldBackstop) backstopRef.current = null;
        else if (bgp && bgp.committed && !lockingRef.current) {
          let { verse } = bgp;
          try {
            verse = (await banidb.getVerse(bgp.shabadId, bgp.verseId)) || verse;
          } catch (_) {
            /* fall back to whatever verse payload we have */
          }
          if (!isCurrentTranscript() || lockingRef.current || backstopRef.current !== bgp) {
            return;
          }
          if (!verse) return; // verse still unfetchable: keep the won slot, retry next decode
          backstopRef.current = null;
          lockRouteRef.current = 'judge-backstop'; // bench trace only
          autopilotLock({ shabadId: bgp.shabadId, verseId: bgp.verseId, verse });
          return;
        }
        if (heldVote || heldBackstop) return; // the next decode shows what is left
        if (!vote && !bgp) {
          // No live evaluation on either slot — rest the switch UI.
          setSwitchView(null);
          setCands([]);
          setDetail('Following');
          // The evaluation died without committing: come back from seeking.
          if (seekingRef.current) {
            seekingRef.current = false;
            try {
              setIsMiscSlide(false);
            } catch (_) {
              // Store unavailable here; the seeking flag above already prevents leaks.
            }
          }
          return;
        }
        // Leader for display: most wins; the vote slot breaks ties (as before).
        const leadSlot = bgp && bgp.wins > (vote ? vote.wins : -1) ? bgp : vote;
        if (leadSlot.lastScore == null) return; // still loading its lines; keep prior UI
        if (STUCK_LOCK_RELEASE_S > 0 && phaseRef.current === 'following' && !lockingRef.current) {
          // STUCK_LOCK_RELEASE_S: no pangti followed since the lock, and another Shabad keeps winning: let go.
          const nowR = Date.now();
          const lockAt = lastAutoDecisionRef.current || 0;
          const movedOn = (ngRef.current.lastProgress || 0) > lockAt;
          if (
            lockAt &&
            !movedOn &&
            nowR - lockAt >= STUCK_LOCK_RELEASE_S * 1000 &&
            leadSlot.wins >= 1
          ) {
            sessionLog.logEvent('stuck_release', {
              session: sessionIdRef.current,
              from: currentShabadIdRef.current,
              heldS: Math.round((nowR - lockAt) / 1000),
              contender: leadSlot.shabadId,
            });
            lastAutoDecisionRef.current = nowR;
            seekingRef.current = false;
            try {
              setMiscSlideText(slideStrings.waheguru);
              setIsMiscSlide(true, true);
            } catch (_) {
              /* Closing store. */
            }
            if (ngEnterSearchingRef.current) ngEnterSearchingRef.current();
            return;
          }
        }
        if (
          seekingRef.current &&
          hypFull.length >= SWITCH_HYP_MIN &&
          leadSlot.wins === 0 &&
          sCurFull >= SWITCH_ACOUSTIC_MIN &&
          sCurFull - leadSlot.lastScore >= SWITCH_ACOUSTIC_MARGIN
        ) {
          seekingRef.current = false;
          try {
            setIsMiscSlide(false);
          } catch (_) {
            /* Closing store. */
          }
        }
        if (
          SEEK_CUR_FIT_S > 0 &&
          seekingRef.current &&
          (fragRef.current.curFitAt || 0) > (fragRef.current.seekUpAt || 0)
        ) {
          seekQuietRef.current = 0;
          seekingRef.current = false;
          sessionLog.logEvent('seeking', {
            session: sessionIdRef.current,
            visible: false,
            curFit: true,
          });
          try {
            setIsMiscSlide(false);
          } catch (_) {
            /* Closing store. */
          }
        }
        if (SEEK_QUIET_S > 0 && seekingRef.current) {
          // The contender stopped winning: after SEEK_QUIET_S seconds, show the followed Shabad again.
          const nowQ = Date.now();
          if (leadSlot.wins > 0) seekQuietRef.current = 0;
          else if (!seekQuietRef.current) seekQuietRef.current = nowQ;
          else if (nowQ - seekQuietRef.current >= SEEK_QUIET_S * 1000) {
            seekQuietRef.current = 0;
            seekingRef.current = false;
            sessionLog.logEvent('seeking', {
              session: sessionIdRef.current,
              visible: false,
              quiet: true,
            });
            try {
              setIsMiscSlide(false);
            } catch (_) {
              /* Closing store. */
            }
          }
        }
        const leadDisplay = leadSlot.display || readPangti(leadSlot.verse);
        // Surface the live comparison so the presenter can see a new shabad being
        // considered (candidate line + how strongly it matches vs. the current one).
        setSwitchView({
          shabadId: leadSlot.shabadId,
          cand: leadDisplay,
          sCand: leadSlot.lastScore,
          sCur: sCurFull,
          wins: Math.min(leadSlot.wins, SWITCH_CONFIRM),
        });

        // The evaluation is live (candidate lines loaded), so keep the candidate
        // on screen even at 0 wins — a single non-winning decode mid-transition
        // must not wipe the words the user is watching. The entry only clears
        // when the evaluation itself winds down (slots cleared above).
        // The bar fills with confirmation progress — never a full bar before
        // any win, so an unconfirmed contender can't read as certain.
        if (leadSlot.verse) {
          setCands([
            {
              shabadId: leadSlot.shabadId,
              verseId: leadSlot.verseId,
              verse: leadSlot.verse,
              display: leadDisplay,
              share: leadSlot.wins / SWITCH_CONFIRM,
            },
          ]);
        }
        if (leadSlot.wins >= 1) {
          setDetail('Checking a new Shabad');
          // A kept pangti gives way to the slide once another Shabad is being sung: the screen only,
          // nothing Autopilot decides.
          if (
            keptRef.current.on &&
            otherSung(leadSlot.wins, keptRef.current.since, Date.now()) &&
            !simranHeard(ngRef.current.simran, Date.now()) && // Waheguru sung is not another Shabad
            ngSungLong()
          )
            showKeptSlide();
          // Genuinely torn between the current shabad and this contender: put
          // up the Waheguru seeking slide instead of a possibly-wrong shabad.
          // Gated on wins >= 2 (a single winning decode flickers too much to
          // flip the projector on), only when no misc slide is already showing
          // (never cover the user's own slide), and only once per evaluation.
          // (Akhand Paath following: the reading is being followed pangti by pangti; a real
          // move away still switches at SWITCH_CONFIRM, without the slide in between.)
          // (Only once the reading has crossed into a next Shabad: a single Shabad read
          // straight through, such as a Hukamnama, keeps the slide and freeze as before.)
          const seqFollowing =
            paathSeqRef.current.on &&
            paathSeqRef.current.streak >= 1 &&
            !!curProfileRef.current?.window;
          if (
            (leadSlot.wins >=
              (SEEK_TRIGGER_WINS > 0 &&
              !(SEEK_ASA >= 2 && baniIdOf(currentShabadIdRef.current) === SWITCH_SPAN_ASA_BANI) &&
              (SEEK_TRIGGER_MOVING_S <= 0 ||
                Date.now() - (ngRef.current.lastProgress || 0) <= SEEK_TRIGGER_MOVING_S * 1000)
                ? SEEK_TRIGGER_WINS
                : 2) ||
              (SEEK_SPANHELD_TRIGGER > 0 && leadSlot.spanHeld)) &&
            !seekingRef.current &&
            !isMiscSlideRef.current &&
            !ngRef.current.ours &&
            guruNow(ngRef.current.names, Date.now()) == null && // a Guru Sahib's name, not a new Shabad
            !seqFollowing &&
            !(AARTI_NO_SEEK && inMedley) &&
            !(
              SEEK_BANI_EXEMPT &&
              baniIdOf(currentShabadIdRef.current) != null &&
              !(SEEK_ASA > 0 && baniIdOf(currentShabadIdRef.current) === SWITCH_SPAN_ASA_BANI)
            ) &&
            !(SEEK_SPANHELD_EXEMPT && leadSlot.spanHeld) &&
            !(
              SEEK_CUR_FIT_S > 0 &&
              Date.now() - (fragRef.current.curFitAt || 0) < SEEK_CUR_FIT_S * 1000
            )
          ) {
            seekingRef.current = true;
            fragRef.current.seekUpAt = Date.now();
            seekQuietRef.current = 0;
            sessionLog.logEvent('seeking', {
              session: sessionIdRef.current,
              visible: true,
              from: currentShabadIdRef.current,
            });
            try {
              setMiscSlideText(slideStrings.waheguru);
              setIsMiscSlide(true);
            } catch (_) {
              seekingRef.current = false;
            }
          }
        } else {
          setDetail('Listening');
        }
        return;
      }

      if (
        lead >= AUTO_LOCK_CONF &&
        best >= DETECT_MIN_EVIDENCE &&
        st.count >= perSearchStable(DETECT_STABLE, scaleFor(leaderId))
      ) {
        lockOnto(cand);
      }
    },
    [
      lockOnto,
      autopilotLock,
      loadShabadProfile,
      searchCanonicalText,
      setIsMiscSlide,
      setMiscSlideText,
    ],
  );

  // Start a blind-detect session: same mic pipeline as start(), but we run the
  // free-decode recognizer in-process and identify + open the shabad ourselves.
  const startDetect = useCallback(async () => {
    cleanup();
    const session = sessionRef.current;
    recognizingRef.current = true;
    contextEvidenceRef.current = null;
    detectVotesRef.current = new Map();
    detectRowsRef.current = new Map();
    detectStableRef.current = { id: null, count: 0 };
    emptyStreakRef.current = 0;
    lastVerseRef.current = null;
    setPos(null);
    setCands([]);
    setStatus('detecting');
    setDetail('Listening for the Shabad');

    // First run only: ensure the model is present + the ONNX session is loaded.
    if (!engine.isReady()) setDetail('Loading the voice model');
    try {
      await engine.ready();
    } catch (e) {
      if (session !== sessionRef.current) return;
      setStatus('error');
      setDetail(`could not prepare the recognition model: ${e?.message || e}`);
      vfError(e?.code === 'MODEL_DOWNLOAD' ? 'model_download_failed' : 'model_load_failed');
      noteModelProblem(e);
      recognizingRef.current = false;
      return;
    }
    if (session !== sessionRef.current) return;
    if (!recognizingRef.current) return; // stopped during the download

    let sampleRate;
    try {
      sampleRate = await startAudio(async (pcm) => {
        const r = recognizerRef.current;
        if (!r || !recognizingRef.current) return;
        const out = await r.push(pcm);
        if (session !== sessionRef.current || recognizerRef.current !== r) return;
        if (out && out.text) {
          noteHeard(out.text, out.confidence);
          searchScaleRef.current = out.paceScale || 1;
          handleTranscript(out.text);
        }
      });
    } catch (e) {
      if (session !== sessionRef.current) return;
      setStatus('error');
      setDetail(e?.message || 'audio setup failed');
      vfError(isMicBlocked(e) ? 'mic_blocked' : 'mic_failed');
      recognizingRef.current = false;
      cleanup();
      return;
    }

    if (session !== sessionRef.current) return;
    try {
      const recognizer = await engine.createRecognizer({
        newSession: true,
        inputSr: sampleRate,
      });
      if (session !== sessionRef.current) return;
      recognizerRef.current = recognizer;
    } catch (e) {
      if (session !== sessionRef.current) return;
      setStatus('error');
      setDetail(`engine init failed: ${e?.message || e}`);
      vfError('engine_init_failed');
      recognizingRef.current = false;
      cleanup();
      return;
    }
    setDetail('Listening');
  }, [cleanup, startAudio, handleTranscript]);

  // One-press hands-free mode. A single continuous mic session: detect a shabad,
  // follow it, and when the singer moves to a different shabad (the follower
  // releases), automatically find and project the next one — no clicks, no
  // confirmations, no person needed at the computer.
  const runAutopilot = useCallback(async () => {
    cleanup();
    const session = sessionRef.current;
    autopilotRef.current = true;
    recognizingRef.current = true;
    phaseRef.current = 'searching';
    lockingRef.current = false;
    currentShabadIdRef.current = null;
    curLinesComparedRef.current = [];
    curWordsComparedRef.current = [];
    curProfileRef.current = null;
    curBaniShabadsRef.current = null;
    paathSeqRef.current = { ...PAATH_SEQ_OFF };
    seqNextRef.current = null;
    boardRef.current.reset();
    setBoard([]);
    resetShelf();
    vetoRef.current = null;
    prevShabadRef.current = null;
    returnSlotRef.current = null;
    curCursorRef.current = null;
    switchCandRef.current = null;
    backstopRef.current = null;
    bsWinsRef.current.clear();
    bsAdoptKeyRef.current = '';
    setSwitchView(null);
    contextEvidenceRef.current = null;
    detectVotesRef.current = new Map();
    detectRowsRef.current = new Map();
    detectStableRef.current = { id: null, count: 0 };
    emptyStreakRef.current = 0;
    lastVerseRef.current = null;
    setPos(null);
    setCands([]);
    setModelProblem('');
    setStatus('detecting');
    setDetail('Starting');
    sessionIdRef.current = Date.now();
    sessionStartRef.current = Date.now();
    let speechModelName = '';
    try {
      // eslint-disable-next-line global-require
      speechModelName = require('../engine/model-choice').current().name || '';
    } catch (_) {
      // the log line goes out without the name
    }
    sessionLog.logEvent('session_start', {
      session: sessionIdRef.current,
      saveAudio: saveAudioRef.current,
      speechModel: speechModelName,
      feature: VF_FEATURE_VERSION,
    });

    if (!engine.isReady()) setDetail('Loading the voice model');
    try {
      await engine.ready();
    } catch (e) {
      if (session !== sessionRef.current) return;
      setStatus('error');
      setDetail(`could not prepare the recognition model: ${e?.message || e}`);
      vfError(e?.code === 'MODEL_DOWNLOAD' ? 'model_download_failed' : 'model_load_failed');
      noteModelProblem(e);
      autopilotRef.current = false;
      recognizingRef.current = false;
      return;
    }
    if (session !== sessionRef.current) return;
    if (!autopilotRef.current) return; // stopped during the download
    ensureFlIndex(); // prepare the corpus while capture starts; never block audio

    let sampleRate;
    try {
      sampleRate = await startAudio(async (pcm) => {
        if (!autopilotRef.current) {
          syncAkpViewRef.current(false); // Autopilot no longer drives: the view back as it was
          return;
        }
        // Performance tiers only while the paath follower follows a read Bani (engine/pace).
        if (engine.pace) {
          // (A single Shabad read straight through, not yet crossed: untiered, as before.)
          // The sync tier (the only one with a short 2.5 s switch window) holds only while the
          // reading goes on: once the follower has not moved on for READ_TIER_IDLE_MS, or our
          // Waheguru slide is up over the Bani, the reading is over and the 4 s switch window
          // comes back, so the Shabad sung next can take over (Renton, Nov 4 and 6: Rehras
          // stayed current through Aarti's first Shabad on 2.5 s windows). A crossed Akhand
          // Paath reading keeps its schedule; fast, lean and min computers run as before.
          const ngs = ngRef.current;
          const readOn =
            phaseRef.current === 'following' &&
            !!(followerRef.current && followerRef.current.readBani) &&
            !(paathSeqRef.current.on && paathSeqRef.current.streak === 0);
          const akhandRead = paathSeqRef.current.on && paathSeqRef.current.streak >= 1;
          const lastRead = Math.max(
            ngs.lastMove || 0,
            ngs.lastFollow || 0,
            ngs.lastProgress || 0,
            lastAutoDecisionRef.current || 0,
          );
          const readOver =
            readOn &&
            !akhandRead &&
            engine.pace.tierName() === 'sync' &&
            (ngs.ours || Date.now() - lastRead >= READ_TIER_IDLE_MS);
          engine.pace.setScoped(readOn && !readOver);
          // Akhand Paath view on the projector while Khalis Autopilot drives a crossed reading.
          syncAkpViewRef.current(
            visibleRef.current &&
              phaseRef.current === 'following' &&
              paathSeqRef.current.on &&
              paathSeqRef.current.streak >= 1 &&
              !!(curProfileRef.current && curProfileRef.current.window),
          );
          // Akhand Paath being followed (the reading window): its listening schedule.
          if (engine.pace.setAkhand) {
            engine.pace.setAkhand(
              phaseRef.current === 'following' &&
                paathSeqRef.current.on &&
                paathSeqRef.current.streak >= 1 &&
                !!(curProfileRef.current && curProfileRef.current.window),
            );
          }
        }
        {
          const sr = sampleRateRef.current || 48000;
          if (!ringRef.current || ringRef.current.sampleRate !== sr) {
            ringRef.current = sessionLog.createRing(CORRECTION_SECONDS, sr);
          }
          ringRef.current.push(pcm);
          // Recorded only here, where Autopilot itself is running, and only when opted in.
          if (recordAudioRef.current) {
            noteRecording(
              audioRecorder.push(pcm, sr, {
                session: sessionIdRef.current,
                feature: VF_FEATURE_VERSION,
              }),
            );
          }
        }
        // Detection runs on EVERY chunk, in both phases. This is what makes
        // autopilot un-stuck: the moment a different shabad clearly takes over,
        // handleTranscript switches us — we no longer depend on the follower
        // releasing (it often won't, because Gurbani lines share words).
        const r = recognizerRef.current;
        if (r) {
          const rout = await r.push(pcm);
          await findBySound();
          if (session !== sessionRef.current || recognizerRef.current !== r) return;
          if (rout && rout.text) {
            noteHeard(rout.text, rout.confidence);
            ngRetProbeRef.current(rout);
            if (phaseRef.current === 'following') ngHeardRef.current(rout);
            searchScaleRef.current = rout.paceScale || 1;
            handleTranscript(rout.text);
          }
        }
        // Not-Gurbani slide: the silence clock (no decode at all for a while).
        ngTickRef.current(null, pcm);
        // While following, also advance the follower for the live line/word cursor.
        if (phaseRef.current === 'following') {
          let f = followerRef.current;
          if (!f) return; // still building the follower after a lock/switch
          // Akhand Paath: the reading window built after a crossing takes over from here,
          // with the same audio and position (seqNextRef; see seqCrossRef).
          const nx = seqNextRef.current;
          if (nx && nx.follower && nx.from === f && !lockingRef.current) {
            if (nx.sid !== currentShabadIdRef.current || !paathSeqRef.current.on) {
              seqNextRef.current = null;
            } else {
              const idxOf = (line) =>
                Number.isInteger(line) && line >= 0
                  ? nx.profile.verses.findIndex((v) => v.verseId === f.verseIds[line])
                  : -1;
              const line = idxOf(f.cur);
              if (line >= 0 && nx.follower.adopt(f, line)) {
                seqNextRef.current = null;
                followerRef.current = nx.follower;
                curProfileRef.current = nx.profile;
                curLinesComparedRef.current = nx.profile.linesCompared;
                curWordsComparedRef.current = nx.profile.verses.map((v) =>
                  (v.words || []).map((w) => new Compared(w)).filter((w) => w.length),
                );
                curBaniShabadsRef.current = nx.profile.shabadIds;
                curCursorRef.current = line;
                curCursorPrevRef.current = curCursorPrevRef.current == null ? null : line;
                f = nx.follower;
              }
            }
          }
          const out = await f.push(pcm);
          // A late result belongs to the follower that produced it, not a new
          // Shabad/session selected while inference was in flight.
          if (!out || followerRef.current !== f || !autopilotRef.current || lockingRef.current) {
            return;
          }
          // Follower released (singer paused, or moved on): hold on screen —
          // the acoustic switch test handles a real move to another shabad.
          if (out.lineIndex == null || out.verseIndex === -1) return;
          // The follower moving on through the Shabad (next pangti, or on along the same one)
          // is Gurbani being heard: it keeps the silence clock fresh (never takes the slide down).
          {
            const ngf = ngRef.current;
            const moved =
              out.lineIndex === (ngf.followLine == null ? -2 : ngf.followLine + 1) ||
              (out.lineIndex === ngf.followLine && out.wordIndex > ngf.followWord);
            // To the very next pangti: the Shabad shown during an Ardas is being read on.
            noteNextMove(ngf.probation, ngf.followLine, out.lineIndex, Date.now());
            ngf.followLine = out.lineIndex;
            ngf.followWord = out.wordIndex == null ? -1 : out.wordIndex;
            if (moved) ngf.lastMove = Date.now(); // the reading goes on, however surely heard
            // Katha: pangti after pangti is a reading, not a pangti said (on along the same one is not).
            if (out.confidence >= NG_FOLLOW_CONF) {
              const on = out.lineIndex - (ngf.kathaLine == null ? out.lineIndex : ngf.kathaLine);
              ngf.kathaLine = out.lineIndex;
              if (on === 1 || on === 2) ngKathaNext();
            }
            if (moved && out.confidence >= NG_FOLLOW_CONF && Date.now() - ngf.lastFollow >= 500) {
              ngf.lastFollow = Date.now();
              ngTickRef.current({ follow: true });
            }
          }
          // Remember where we are so the switch test can score the current shabad
          // relative to the cursor (not as a global max over all its lines).
          curCursorRef.current = out.lineIndex;
          // Akhand Paath: a fix inside the next Shabad of the reading window. Judged before
          // the switch-evaluation freeze below: crossing is this mode's own decision.
          {
            const prof = curProfileRef.current;
            const ps = paathSeqRef.current;
            if (prof && prof.window && ps.on && out.verseId != null) {
              const curSid = currentShabadIdRef.current;
              const vs = prof.verseShabad.get(out.verseId);
              if (vs != null && vs !== curSid) {
                if (out.confidence < UI_MOVE_CONF) return;
                if (vs < curSid) {
                  // The previous Shabad's last pangti still heard: hold. If it keeps being
                  // heard (the reading went back, or the crossing was wrong), go back to it.
                  const nowB = Date.now();
                  ps.back =
                    ps.back && ps.back.sid === vs
                      ? { sid: vs, n: ps.back.n + 1, since: ps.back.since }
                      : { sid: vs, n: 1, since: nowB };
                  if (
                    ps.back.n >= PAATH_SEQ_BACK_FIXES &&
                    nowB - ps.back.since >= PAATH_SEQ_BACK_MS
                  ) {
                    const verse = (prof.rawLines || [])[out.lineIndex];
                    paathSeqRef.current = { ...PAATH_SEQ_OFF };
                    seqNextRef.current = null;
                    sessionLog.logEvent('paath_seq_off', {
                      session: sessionIdRef.current,
                      shabadId: curSid,
                      why: 'previous',
                      to: vs,
                    });
                    if (verse && autopilotLockRef.current && !lockingRef.current) {
                      autopilotLockRef.current(
                        { shabadId: vs, verseId: out.verseId, verse },
                        { promote: true },
                      );
                    }
                  }
                  return;
                }
                ps.back = null;
                const prev = curCursorPrevRef.current;
                const stepped =
                  prev != null &&
                  prof.verseShabad.get((prof.verses[prev] || {}).verseId) === curSid &&
                  out.lineIndex > prev &&
                  out.lineIndex - prev <= 2;
                const nowMs = Date.now();
                ps.cross =
                  ps.cross.sid === vs
                    ? { sid: vs, n: ps.cross.n + 1, since: ps.cross.since }
                    : { sid: vs, n: 1, since: nowMs };
                const held = nowMs - ps.cross.since;
                const isNext = vs === curSid + 1;
                const stayed = isNext
                  ? ps.cross.n >= PAATH_SEQ_CROSS && held >= PAATH_SEQ_CROSS_MS
                  : ps.cross.n >= PAATH_SEQ_SKIP && held >= PAATH_SEQ_SKIP_MS;
                // Open it on a plain step over the boundary, or once the fix has stayed
                // there; one stray fix on a look-alike pangti opens nothing.
                // The first crossing of a reading must stay (a Hukamnama or read-through that
                // simply ends never opens the next Shabad on one look-alike fix).
                if (!((stepped && isNext && ps.streak >= 1) || stayed)) return;
                seqCrossRef.current(vs, out);
              } else if (vs === curSid && out.confidence >= UI_MOVE_CONF) {
                ps.cross = { sid: null, n: 0 };
                ps.back = null; // the reading is in the current Shabad: no going back
                // Lines coming back (sung, not read): back to the Shabad follower.
                if (prev2Back(curCursorPrevRef.current, out.lineIndex)) {
                  ps.backs += 1;
                  if (ps.backs >= PAATH_SEQ_BACKS) {
                    seqOffRef.current(out, 'back');
                    return;
                  }
                }
                curCursorPrevRef.current = out.lineIndex;
              }
            }
          }
          // A followed row that is not on screen (see loadFollowRows): the switch test
          // already scores from it; the screen holds its line.
          const curProf = curProfileRef.current;
          if (curProf && curProf.offScreen && curProf.offScreen.has(out.lineIndex)) return;
          // Don't chase the highlight onto a similar-worded line of the OLD shabad:
          // hold position on low-confidence frames, and freeze entirely while a
          // switch is being evaluated (the current shabad is likely being left).
          // (Akhand Paath following keeps moving with the reader while the judge evaluates.)
          const evaluatingSwitch =
            switchCandRef.current &&
            switchCandRef.current.wins >= 1 &&
            !(
              paathSeqRef.current.on &&
              paathSeqRef.current.streak >= 1 &&
              curProfileRef.current?.window
            );
          if (evaluatingSwitch || out.confidence < UI_MOVE_CONF) return;
          // A Jaikara or the Fateh is heard: the pangti on screen stays (CALL_HOLD).
          if (out.verseId !== lastVerseRef.current && ngCallHoldsLine(out)) return;
          // Just after a sevadaar line move, their pangti stands unless the follower moves
          // on to the next one or clearly insists on another (lineRespect.js). No hold:
          // always written, as before.
          const lr = lineRespectRef.current;
          const nowMs = Date.now();
          const gate = lr.gate(out, nowMs, f);
          if (gate.write) {
            setPos({
              lineIndex: out.lineIndex,
              wordIndex: out.wordIndex,
              confidence: out.confidence,
              shabadId: currentShabadIdRef.current,
            });
          }
          // (Not while our Waheguru slide is up: a line written to the screen clears the slide,
          // and the follower may still be on the Shabad from before the Ardas.)
          if (
            gate.write &&
            out.verseId != null &&
            out.verseId !== lastVerseRef.current &&
            !ngRef.current.ours
          ) {
            lastVerseRef.current = out.verseId;
            if (screenLostRef.current && projectCurrentRef.current) {
              // The kirtan moved on in the followed Shabad while a ceremony was on screen:
              // put the Shabad (or Bani) back, at this pangti.
              screenLostRef.current = false;
              projectCurrentRef.current();
            } else setActiveVerseId(out.verseId);
            setLineNumber(
              ((curProf && curProf.screenLines && curProf.screenLines[out.lineIndex]) ??
                out.lineIndex) + 1,
            );
            const moved = lr.afterWrite(out.verseId, out.lineIndex, nowMs, f);
            if (moved) {
              const fields = {
                session: sessionIdRef.current,
                shabadId: currentShabadIdRef.current,
                ...moved,
                why: gate.reason,
              };
              const type = moved.kind === 'next' ? 'sevadaar_line_next' : 'sevadaar_line_override';
              sessionLog.logEvent(type, fields);
              if (SHADOW_BUILD && shadowBus.active()) shadowBus.note({ type, ...fields });
            }
          }
          // Straight-through reading of a Rehras or Sohila shabad: open the Bani.
          const sid = currentShabadIdRef.current;
          if (seqReadRef.current.id !== sid) {
            seqReadRef.current = {
              id: sid,
              last: -1,
              lines: new Set(),
              fired: false,
              aarti: false,
            };
          }
          const sr = seqReadRef.current;
          if (
            typeof sid === 'number' &&
            !PAATH_SKIP_SHABADS.has(sid) &&
            !sr.fired &&
            out.lineIndex !== sr.last
          ) {
            if (out.lineIndex < sr.last) {
              sr.lines = new Set();
              // Sung, not read (a line came back): a shabad that is a copy of an Aarti piece
              // (Sohila's Gagan mai thaal) is the Aarti being sung, so open the Aarti Bani at
              // this line; from inside the Bani the next pieces follow without a new search.
              if (!sr.aarti) {
                sr.aarti = true;
                const lineText = (curProfileRef.current?.rawLines || [])[out.lineIndex];
                getBaniIndex()
                  .then(async (index) => {
                    const own = (index.byShabad.get(sid) || []).map((x) => x.bani);
                    let copies = null;
                    if (!own.includes(AARTI_BANI))
                      copies = await paathCopies(sid, index).catch(() => null);
                    const inAarti = own.includes(AARTI_BANI) || (copies && copies.has(AARTI_BANI));
                    if (
                      !inAarti ||
                      !lineText ||
                      session !== sessionRef.current ||
                      !autopilotRef.current ||
                      lockingRef.current ||
                      currentShabadIdRef.current !== sid ||
                      !autopilotLockRef.current
                    ) {
                      return;
                    }
                    // The Aarti row with this line's text (the copy's own verse id differs).
                    const prof = await loadBaniProfile(AARTI_BANI);
                    const want = new Compared(anvaad.unicode(lineText));
                    let at = prof.rawLines.findIndex((l) => sameCompared(anvaad.unicode(l), want));
                    if (at < 0)
                      at = prof.rawLines.findIndex(
                        (l) => partialRatio(anvaad.unicode(l), want) >= 90,
                      );
                    if (at < 0 || currentShabadIdRef.current !== sid || lockingRef.current) return;
                    autopilotLockRef.current(
                      {
                        shabadId: `${BANI_KEY}${AARTI_BANI}`,
                        verseId: prof.verses[at].verseId,
                        verse: prof.rawLines[at],
                      },
                      { promote: true },
                    );
                  })
                  .catch(() => {});
              }
            }
            sr.lines.add(out.lineIndex);
            sr.last = out.lineIndex;
            if (sr.lines.size >= PAATH_READ_LINES) {
              sr.fired = true;
              const { verseId } = out;
              const verse = (curProfileRef.current?.rawLines || [])[out.lineIndex];
              getBaniIndex()
                .then(async (index) => {
                  const copies = await paathCopies(sid, index).catch(() => new Map());
                  const banis = [
                    ...new Set([
                      ...(index.byShabad.get(sid) || []).map((x) => x.bani),
                      ...copies.keys(),
                    ]),
                  ]
                    .filter((b) => PAATH_READ_BANIS.includes(b))
                    .filter((b) =>
                      readRuleMayOpen(b, sid, index.userShabads, paathSeqRef.current.on),
                    );
                  if (
                    banis.length !== 1 ||
                    !verse ||
                    session !== sessionRef.current ||
                    !autopilotRef.current ||
                    lockingRef.current ||
                    currentShabadIdRef.current !== sid ||
                    !autopilotLockRef.current
                  ) {
                    return;
                  }
                  autopilotLockRef.current(
                    { shabadId: `${BANI_KEY}${banis[0]}`, verseId, verse },
                    { promote: true },
                  );
                })
                .catch(() => {});
            }
          }
          // Akhand Paath detection (PAATH_SEQ_*): this plain Shabad read straight through
          // at a reading pace, and no Bani has it: follow the reading window from here.
          seqDetectRef.current(sid, out);
        }
      });
    } catch (e) {
      if (session !== sessionRef.current) return;
      setStatus('error');
      setDetail(e?.message || 'audio setup failed');
      vfError(isMicBlocked(e) ? 'mic_blocked' : 'mic_failed');
      autopilotRef.current = false;
      recognizingRef.current = false;
      cleanup();
      return;
    }
    if (session !== sessionRef.current) return;
    sampleRateRef.current = sampleRate;

    try {
      const recognizer = await engine.createRecognizer({
        newSession: true,
        inputSr: sampleRate,
        windowS: AP_SEARCH_WIN_S, // starts in the searching phase
        hopS: AP_REC_HOP_S,
      });
      if (session !== sessionRef.current) return;
      recognizerRef.current = recognizer;
      finderRef.current = recognizer.createFinder({
        search: async (text, n) => {
          const client = warmIndex.get();
          if (client) return client.search(text, n);
          ensureFlIndex(); // still being built: the sound does not wait for it
          return null;
        },
        load: loadShabadProfile,
        same: isSameGurbani,
      });
      if (!shadowing()) vfRunReady();
    } catch (e) {
      if (session !== sessionRef.current) return;
      setStatus('error');
      setDetail(`engine init failed: ${e?.message || e}`);
      vfError('engine_init_failed');
      autopilotRef.current = false;
      recognizingRef.current = false;
      cleanup();
      return;
    }
    setDetail('Listening for the Shabad');
  }, [
    cleanup,
    startAudio,
    handleTranscript,
    enterSearching,
    ensureFlIndex,
    setActiveVerseId,
    setLineNumber,
  ]);
  // One start in flight at a time: a Start that arrives while a run (hidden or from the
  // panel) is still initialising joins it instead of racing it. Stop clears it (cleanup).
  const startAutopilot = useCallback(() => {
    if (startInFlightRef.current) return startInFlightRef.current;
    const p = runAutopilot().finally(() => {
      if (startInFlightRef.current === p) startInFlightRef.current = null;
    });
    startInFlightRef.current = p;
    return p;
  }, [runAutopilot]);

  // While listening, if the presenter switches to a different shabad or bani (via
  // any menu — search, history, favorites, arrows, bani picker), re-attach to the
  // new content so we stop matching against the previous one's lines.
  useEffect(() => {
    // Autopilot owns its own content switching within one continuous session —
    // never let the manual re-attach path tear it down.
    if (autopilotRef.current) return;
    const active = status === 'listening' || status === 'connecting';
    if (!active) return;
    if (isCeremonyBani) {
      // Switched to an unsupported content type — stop cleanly.
      stop();
      setStatus('error');
      setDetail("Khalis Autopilot supports Shabads and Banis — ceremonies aren't supported yet.");
      return;
    }
    let key = null;
    if (isSundarGutkaBani && sundarGutkaBaniId) key = `bani:${sundarGutkaBaniId}`;
    else if (activeShabadId) key = `shabad:${activeShabadId}`;
    if (key && key !== followingKeyRef.current) {
      start();
    }
  }, [activeShabadId, sundarGutkaBaniId, isSundarGutkaBani, isCeremonyBani, status, start, stop]);

  // Shadow mode: follow silently whenever a shadow recording session is running, and
  // step aside while the computer is busy (resuming once it has calmed down).
  const shadowStateRef = useRef({ running: false, paused: false, since: 0, cpu: null, up: null });
  const shadowStatusRef = useRef('');
  shadowStatusRef.current = `${status}: ${detail}`;
  useEffect(() => {
    if (!SHADOW_BUILD) return undefined;
    const check = () => {
      const st = shadowStateRef.current;
      const nowMs = Date.now();
      // Once a minute while Voice-Follow listens (hidden or from the panel): how long a
      // model pass takes, how many it finishes per second and how far the audio backlog
      // is, so the data shows how close this computer is to falling behind.
      if (shadowBus.active() && autopilotRef.current && nowMs - (st.lastPerfLog || 0) >= 60000) {
        st.lastPerfLog = nowMs;
        const perf = engine.perfStats ? engine.perfStats() : null;
        if (perf) {
          const b = backlogRef.current;
          shadowBus.note({
            type: 'perf',
            ...perf,
            ...(engine.pace ? engine.pace.describe() : {}),
            backlogSec: Math.round(b.seconds * 100) / 100,
            backlogPeak: Math.round(b.peak * 100) / 100,
            merges: b.merges,
          });
        }
      }
      // The sevadaar is driving Voice-Follow from the panel: no hidden run until they stop.
      if (visibleRef.current) {
        st.running = false;
        return;
      }
      // CPU load over the last 30 s (the check itself runs every 5 s so a session that
      // just started is followed quickly).
      let busy = null;
      if (!st.cpu || nowMs - st.cpuAt >= 30000) {
        const sample = cpuSample();
        if (st.cpu) {
          const dt = sample.total - st.cpu.total;
          busy = dt > 0 ? 1 - (sample.idle - st.cpu.idle) / dt : null;
        }
        st.cpu = sample;
        st.cpuAt = nowMs;
      }
      // CPU load once a minute, so a slow result can later be traced to a busy computer.
      if (busy != null && shadowBus.active() && nowMs - (st.lastCpuLog || 0) >= 60000) {
        st.lastCpuLog = nowMs;
        shadowBus.note({ type: 'cpu', busy: Math.round(busy * 100) / 100 });
      }
      // Busy means two readings in a row (a minute): one spike is not a busy computer.
      if (busy != null) st.busyRuns = busy > SHADOW_CPU_PAUSE ? (st.busyRuns || 0) + 1 : 0;
      if (st.running && st.busyRuns >= 2 && nowMs - st.since > 60000) {
        st.paused = true;
        st.since = nowMs;
        shadowBus.setPaused(true);
        shadowBus.system({ bani: null, shabadId: null, verseId: null, slide: null });
        stop();
        st.running = false;
        return;
      }
      if (st.paused && busy != null && busy < SHADOW_CPU_RESUME && nowMs - st.since > 300000) {
        st.paused = false;
        shadowBus.setPaused(false);
      }
      // Voice-Follow stopped itself (its mic ended, an error): start it again.
      if (st.running && !autopilotRef.current) st.running = false;
      // Record whether hidden Voice-Follow is actually listening (model and mic up), so
      // a machine where it cannot run (missing system files, no model) shows in the data.
      const up = !!(autopilotRef.current && recognizerRef.current);
      if (shadowBus.active() && !st.paused && st.running && up !== st.up) {
        if (up || nowMs - st.since > 60000) {
          st.up = up;
          shadowBus.note({ type: up ? 'vf_up' : 'vf_down', status: shadowStatusRef.current });
        }
      }
      if (shadowBus.active() && !st.running && !st.paused) {
        st.running = true;
        st.since = nowMs;
        startAutopilot();
      } else if (!shadowBus.active() && st.running) {
        st.running = false;
        stop();
      }
    };
    const timer = setInterval(check, 5000);
    const first = setTimeout(check, 2000);
    return () => {
      clearInterval(timer);
      clearTimeout(first);
    };
  }, [startAutopilot, stop]);

  const listening = status === 'listening' || status === 'connecting';
  const detecting = status === 'detecting';
  const running = listening || detecting; // a session (follow or detect) is running
  // In a tester build a run that the sevadaar did not start is the hidden shadow run: the
  // panel shows it as idle, and Start hands the screen to Voice-Follow.
  const hiddenRun = SHADOW_BUILD && running && !visibleRef.current;
  const active = running && !hiddenRun;
  // The Autopilot tab shows a live dot while a session runs behind the Search tab.
  useEffect(() => {
    setAutopilotLive(active);
  }, [active, setAutopilotLive]);
  // Is somebody watching? (presence.js). It asks only about a pangti that is being followed on screen.
  const canAskRef = useRef(false);
  canAskRef.current = active && !!currentView && !ngHoldView && !isMiscSlide;
  const answerPresence = (how) => {
    presence.answer(how);
    setPresenceView(how === 'fix' ? 'fix' : '');
  };
  answerPresenceRef.current = answerPresence;
  useEffect(() => {
    if (!active) return undefined;
    presence.begin();
    let at = null; // Chromium also sends mousemove when the page moves under a still mouse
    const onMove = (e) => {
      const moved = at && (at.x !== e.screenX || at.y !== e.screenY);
      at = { x: e.screenX, y: e.screenY };
      if (moved) presence.used();
    };
    // 'vf-presence': a Sync controller with the right PIN (bani-controller/hooks/use-socket-listeners.js).
    const uses = ['mousedown', 'wheel', 'keydown', 'touchstart', 'vf-presence'];
    window.addEventListener('mousemove', onMove, { passive: true, capture: true });
    uses.forEach((name) =>
      window.addEventListener(name, presence.used, { passive: true, capture: true }),
    );
    let shown = '';
    const timer = setInterval(() => {
      const state = presence.tick({
        akhand: paathSeqRef.current.on,
        canAsk: canAskRef.current,
      });
      if (state && state !== shown) setPresenceView(state);
      shown = state;
    }, PRESENCE_TICK_MS);
    return () => {
      clearInterval(timer);
      window.removeEventListener('mousemove', onMove, { capture: true });
      uses.forEach((name) => window.removeEventListener(name, presence.used, { capture: true }));
      presence.end();
      setPresenceView('');
    };
  }, [active, setPresenceView]);
  useEffect(() => {
    if (presenceView !== 'fix') return undefined;
    const timer = setTimeout(() => setPresenceView(''), PRESENCE_FIX_MS);
    return () => clearTimeout(timer);
  }, [presenceView, setPresenceView]);
  // Recording ends the moment Autopilot stops or the setting is turned off (also from the sign).
  useEffect(() => {
    if (active && recordAudio) return;
    audioRecorder.stop();
    noteRecording(false);
  }, [active, recordAudio, noteRecording]);
  useEffect(
    () => () => {
      audioRecorder.stop();
      noteRecording(false);
    },
    [noteRecording],
  );
  // A held card fades and goes on time even when no decode arrives (a pause in the singing).
  const shelfShown = shelf.length > 0;
  useEffect(() => {
    if (!active || !shelfShown) return undefined;
    const timer = setInterval(() => publishBoard(true), 1000);
    return () => clearInterval(timer);
  }, [active, shelfShown, publishBoard]);
  // Keep the microphone list current: devices come and go, and their names only
  // appear once the microphone has been allowed (so read it again after a session).
  useEffect(() => {
    const md = navigator.mediaDevices;
    if (!md || !md.enumerateDevices) return undefined;
    let live = true;
    const refresh = () =>
      md
        .enumerateDevices()
        .then((devices) => {
          if (!live) return;
          const inputs = devices.filter((d) => d.kind === 'audioinput');
          const alias = inputs.find((d) => d.deviceId === 'default');
          setMics({
            list: inputs.filter((d) => d.deviceId !== 'default' && d.deviceId !== 'communications'),
            defaultGroup: alias ? alias.groupId : null,
          });
        })
        .catch(() => {});
    refresh();
    if (md.addEventListener) md.addEventListener('devicechange', refresh);
    return () => {
      live = false;
      if (md.removeEventListener) md.removeEventListener('devicechange', refresh);
    };
  }, [active]);
  const chooseMic = (deviceId) => {
    setMicId(deviceId);
    saveMicPref(deviceId);
    // An iPhone picked by hand is picked on purpose: no microphone warning for it.
    const picked = mics.list.find((d) => d.deviceId === deviceId);
    if (picked && isPhoneInput(picked.label)) micReminder.choose(picked.label, 'phone');
  };
  const activeRef = useRef(active);
  activeRef.current = active;
  // The speech model chosen in the settings: changed at once while idle, else when listening stops.
  const [speechPick, setSpeechPick] = useState(speechChoice.picked);
  useEffect(() => speechChoice.onChange(() => setSpeechPick(speechChoice.picked())), []);
  useEffect(() => {
    if (active) return;
    engine.applyPick({ idle: () => !activeRef.current }).then((changed) => {
      // A hidden run still hears through the model before: stop it, and the check above starts it again.
      if (changed && autopilotRef.current && !visibleRef.current) stop();
    });
  }, [active, speechPick, stop]);
  // The same for a microphone chosen, or plugged back in, while a hidden run listens: it must not go
  // on hearing the old one.
  useEffect(() => {
    if (SHADOW_BUILD && autopilotRef.current && !visibleRef.current && !hearsChosenMic()) stop();
  }, [micId, mics.list, stop]);
  // The picker shows the saved microphone, else the system default, else the first one.
  const shownMic =
    mics.list.find((d) => d.deviceId === micId) ||
    mics.list.find((d) => mics.defaultGroup && d.groupId === mics.defaultGroup) ||
    mics.list[0] ||
    null;
  // Human-readable status line (avoids surfacing internal states like "idle").
  let statusText =
    status === 'idle'
      ? 'Press Start for Khalis Autopilot'
      : `${STATUS_LABEL[status] || status}${detail ? ` · ${detail}` : ''}`;
  if (hiddenRun || (SHADOW_BUILD && !active)) statusText = 'Press Start for Khalis Autopilot';
  if (status === 'error' && modelProblem && !hiddenRun)
    statusText = `Khalis Autopilot cannot start: ${modelProblem}`;

  // Live stats (shown while listening). Word is 1-based like the line; confidence
  // reads as a friendly percentage.

  // Main button: Stop while a session runs, else Start. Autopilot is the default
  // hands-free experience; manual follow / one-shot detect are the fallbacks.
  // Visible mode in a tester build: stop the hidden run, mark the session, and start for
  // real; Stop hands the shadow back (the shadow state machine restarts the hidden run).
  // Start adopting a hidden run that is following: put its Shabad (or Bani) and line on the
  // real screen with the same actions a lock uses (in shadow mode they only went to the bus).
  const projectCurrent = () => {
    const id = currentShabadIdRef.current;
    const locked = lockedVerseRef.current || {};
    const verseId = lastVerseRef.current ?? locked.verseId ?? null;
    const baniId = baniIdOf(id);
    if (baniId != null) {
      // Same length bookkeeping as a visible lock, so Stop parks this raise (stop branch)
      // and the user's own length comes back once the screen moves on.
      if (pendingLengthRef.current) {
        if (!lengthOverrideRef.current)
          lengthOverrideRef.current = { ...pendingLengthRef.current, real: true };
        setPendingLength(null);
      }
      const wantLength = baniLengthFor(baniId, userLength());
      if (wantLength && wantLength !== baniLengthRef.current) {
        if (!lengthOverrideRef.current) lengthOverrideRef.current = { prev: userLength() };
        Object.assign(lengthOverrideRef.current, { to: wantLength, baniId, real: true });
        setBaniLengthRef.current(wantLength);
      }
      // A line position left from the Shabad or Bani followed before is not this Bani's: the screen would
      // put the new Bani at that line (its first line after a Shabad followed at line 1) until the next
      // pangti. Cleared here; the follower sets this Bani's own line as it moves.
      setLineNumber(null);
      updatePaneRef.current('bani', baniId, verseId);
      setIsCeremonyBani(false);
      setSingleDisplayActiveTab('shabad');
      setIsSundarGutkaBani(true);
      setSundarGutkaBaniId(baniId);
      if (verseId != null) setActiveVerseId(verseId);
    } else {
      openShabadRef.current(id, verseId, verseId === locked.verseId ? locked.verse : undefined);
    }
  };
  projectCurrentRef.current = projectCurrent;
  // A theme tile on the Ceremonies screen (e.g. Anand Karaj in the Floral theme) opens that
  // ceremony on screen by design (CeremonyPane onThemeClick). Autopilot keeps listening;
  // once it hears the next pangti of the Shabad it is following, it puts that Shabad back.
  // A real move to another Shabad still goes through the normal switch.
  useEffect(() => {
    screenLostRef.current = screenTakenByCeremony({
      following:
        autopilotRef.current &&
        phaseRef.current === 'following' &&
        currentShabadIdRef.current != null,
      visible: !shadowing(),
      isCeremonyBani,
    });
  }, [isCeremonyBani]);
  // What the store shows: a change the app did not just write is the sevadaar's (a pangti
  // click, arrow keys, a controller, or opening another Shabad / Bani). Counted only.
  useEffect(() => {
    try {
      const sc = vfScreenRef.current;
      let key = null;
      if (isSundarGutkaBani && sundarGutkaBaniId) key = `${BANI_KEY}${sundarGutkaBaniId}`;
      else if (activeShabadId != null) key = String(activeShabadId);
      const verse = activeVerseId != null ? activeVerseId : null;
      const prevKey = sc.screenKey;
      const prevVerse = sc.screenVerse;
      sc.screenKey = key;
      sc.screenVerse = verse;
      const r = vfRunRef.current;
      if (!r || shadowing() || key == null || (key === prevKey && verse === prevVerse)) return;
      const t = Date.now();
      const recent = t - sc.appAt <= 1500; // the app's own change still settling in the store
      const appOwned =
        (key === sc.appKey && (verse == null || verse === sc.appVerse || recent)) ||
        (recent && key === sc.prevKey);
      if (appOwned || t < sc.tapUntil) return;
      vfAnalytics.correction(r.manual(key !== prevKey ? 'shabad' : 'pangti'));
      // Changing the screen answers "Still following along?". Only with the computer (or a controller) just
      // used: a change of Autopilot's own taken for the sevadaar's must not count as somebody there.
      if (presence.usedWithin(3000)) answerPresenceRef.current('change');
    } catch (_) {
      /* usage counts never get in the way */
    }
  }, [activeShabadId, sundarGutkaBaniId, isSundarGutkaBani, activeVerseId]);
  // Every 30 s while a visible run lasts: the mode it follows in, the performance tier and
  // audio backlog, and a heartbeat summary every 15 min (long diwans, crashes).
  useEffect(() => {
    let last = Date.now();
    const timer = setInterval(() => {
      try {
        const t = Date.now();
        const r = vfRunRef.current;
        const ms = t - last;
        last = t;
        if (!r || shadowing()) return;
        const id = currentShabadIdRef.current;
        if (autopilotRef.current && phaseRef.current === 'following' && id != null) {
          let how = 'kirtan';
          if (String(id).startsWith(BANI_KEY)) {
            how = followerRef.current && followerRef.current.readBani ? 'paath' : 'bani';
          }
          r.mode(how, ms);
        }
        const pace = engine.pace ? engine.pace.describe() : {};
        r.perf({
          tier: pace.tier,
          passMs: pace.passMs != null ? pace.passMs : pace.selfTestMs,
          backlogPeak: backlogRef.current ? backlogRef.current.peak : null,
        });
        if (r.beatDue()) {
          vfAnalytics.track('vf_session_heartbeat', {
            label: r.label(vfPressesRef.current),
            value: r.minutes(),
          });
        }
      } catch (_) {
        /* usage counts never get in the way */
      }
    }, 30000);
    return () => clearInterval(timer);
  }, []);
  const takeOver = async () => {
    vfPressesRef.current += 1;
    clearTimeout(ratingTimerRef.current);
    setAskRating(false);
    shadowStateRef.current.running = false;
    // A hidden run exists (starting, searching, locking or following): adopt it in every
    // phase and keep its evidence, recognizer and index. Never restart the pipeline: the
    // restart threw away a lock made seconds earlier, cancelled the first run's index
    // build and sent every Start back to a cold search. A lock still committing simply
    // finishes on the real screen now that the run is visible.
    // Read the refs, not the rendered `hiddenRun`: a hidden run that began since the last
    // render (the shadow check runs every 5 s) must be adopted too, not raced.
    // Except one that hears another microphone than the one chosen now (the mixer was picked after
    // it began): it is stopped below and a new run opens the chosen one.
    const live =
      SHADOW_BUILD &&
      !visibleRef.current &&
      (autopilotRef.current || recognizerRef.current) &&
      hearsChosenMic();
    if (live) {
      const following = phaseRef.current === 'following' && currentShabadIdRef.current != null;
      vfRunBegin('adopted');
      // The hidden run's Waheguru slide was never on the real screen: a slide there now is the
      // sevadaar's, never Autopilot's to take down.
      if (ngRef.current.ours && SHADOW_BUILD) shadowBus.system({ slide: null });
      ngSetHold(null);
      setNgHoldView(null);
      setNameListed(null);
      ngRef.current = { ...ngFresh(), lastFit: Date.now(), lastSung: Date.now() };
      setKept(false);
      isMiscSlideRef.current = isMiscSlide;
      visibleRef.current = true;
      if (recognizerRef.current) vfRunReady(); // the hidden run is already listening
      if (following) vfRunLock(currentShabadIdRef.current, 'adopt');
      window.dispatchEvent(new CustomEvent('vf-shadow-start'));
      shadowBus.setVisible(true);
      if (following) projectCurrent();
      setVisTick((n) => n + 1);
      return;
    }
    if (running || autopilotRef.current || recognizingRef.current) stop();
    // Clear what the hidden run left in the panel before it becomes visible: otherwise the
    // panel showed the hidden run's Shabad and candidates for a moment (a tall card that then
    // shrank to "Finding") until the new run's microphone start cleared them.
    setCurrentView(null);
    setPos(null);
    rankedViewRef.current = 0;
    setRankedView([]);
    setBoard([]);
    resetShelf();
    vfRunBegin('cold');
    visibleRef.current = true;
    // A shadow session starts now if none is running, so this whole run is recorded.
    window.dispatchEvent(new CustomEvent('vf-shadow-start'));
    shadowBus.setVisible(true);
    await startAutopilot();
  };
  const release = () => {
    vfPressesRef.current += 1;
    vfRunEnd('user');
    stop();
    visibleRef.current = false;
    setKept(false);
    isMiscSlideRef.current = false; // the hidden run's own slides start from none
    shadowStateRef.current.up = null; // so the hidden run's vf_up is logged again
    shadowBus.setVisible(false);
    // One tap of feedback, offered briefly after Stop.
    setAskRating(true);
    clearTimeout(ratingTimerRef.current);
    ratingTimerRef.current = setTimeout(() => setAskRating(false), RATING_ASK_MS);
  };
  const rate = (value) => {
    shadowBus.note({ type: 'rating', value });
    // Anonymous thumbs up/down for everyone (the session note above only reaches testers who share recordings).
    vfAnalytics.track('vf_rating', { label: value === 'up' ? 'up' : 'down' });
    clearTimeout(ratingTimerRef.current);
    setAskRating(false);
  };
  let onMainClick = start;
  if (SHADOW_BUILD) onMainClick = active ? release : takeOver;
  else if (active)
    onMainClick = () => {
      vfPressesRef.current += 1;
      vfRunEnd('user');
      stop();
    };
  else if (autopilot)
    onMainClick = () => {
      vfPressesRef.current += 1;
      vfRunBegin('cold');
      startAutopilot();
    };
  else if (autoDetect) onMainClick = startDetect;

  const currentLabel = isMiscSlide ? 'Slide held' : 'Following';
  // The line the follower is on right now (the follower indexes the same line
  // list as the profile), falling back to the lock line until the first fix.
  const profLines = (curProfileRef.current && curProfileRef.current.displayLines) || null;
  const posIsCurrent =
    pos && currentView && pos.shabadId === currentView.id && typeof pos.lineIndex === 'number';
  const liveLine =
    (posIsCurrent && profLines && profLines[pos.lineIndex]) ||
    (currentView && currentView.line) ||
    null;
  // Option: preview the next lines once the app is sure of the Shabad (>= 95%).
  let showNext = true; // one faint next line under the current line, once sure (>= 95%)
  try {
    showNext = window.localStorage.getItem('vf-next-lines') !== '0';
  } catch (e) {
    showNext = true;
  }
  // The next pangti: from the follower's position, else the line after the one on screen.
  let nextLine = null;
  let atEnd = false;
  if (showNext && currentView && profLines) {
    let at = posIsCurrent ? pos.lineIndex : -1;
    if (at < 0 && liveLine) at = profLines.findIndex((l) => l === liveLine);
    if (at >= 0 && at + 1 < profLines.length) {
      nextLine = profLines[at + 1] || null;
    }
    // On the last pangti there is no next one: the row says so instead of standing empty.
    else if (at >= 0 && at + 1 >= profLines.length) atEnd = true;
  }
  // Volume label: no sound (red), low (amber), good (green), great (dark green), with a
  // little hysteresis so it doesn't flicker (see VOL_* above).
  const vol = volumeRef.current;
  const p80 = (xs) => {
    const sorted = [...xs].sort((a, b) => a - b);
    return sorted.length ? sorted[Math.floor(0.8 * (sorted.length - 1))] : 0;
  };
  const rmsMid = p80(vol.hist.slice(-VOL_LEVEL_WINDOWS));
  const deadMic = vol.hist.length >= VOL_SILENT_WINDOWS && p80(vol.hist) < VOL_SILENT_RMS;
  // Hysteresis: to move up a level the loudness must clear the line by 25%.
  const over = (line, level) => {
    const climbing = VOL_ORDER.indexOf(vol.state) < VOL_ORDER.indexOf(level);
    return rmsMid >= (climbing ? line * 1.25 : line);
  };
  // Dropping from good needs the whole last 8 s to be quiet, so a pause doesn't flash amber.
  const wasGood = vol.state === 'good' || vol.state === 'great';
  let volState = vol.state;
  if (vol.hist.length >= 4) {
    if (over(VOL_GREAT_RMS, 'great')) volState = 'great';
    else if (over(VOL_GOOD_RMS, 'good') || (wasGood && p80(vol.hist) >= VOL_GOOD_RMS)) {
      volState = 'good';
    } else if (deadMic) volState = 'none';
    else if (rmsMid >= VOL_SILENT_RMS || vol.state !== 'none') volState = 'low';
  }
  vol.state = volState;
  const volBars = VOL_ORDER.indexOf(volState);
  const volumeLabel = (
    <span
      className={`vf-ap-vol is-${volState}`}
      role="status"
      title={i18n.t('VOICE_FOLLOW.VOL_TIP')}
    >
      <span className="vf-ap-vol-bars" aria-hidden="true">
        {[0, 1, 2].map((i) => (
          <i key={i} className={i < volBars ? 'is-on' : ''} />
        ))}
      </span>
      {i18n.t(`VOICE_FOLLOW.VOL_${volState.toUpperCase()}`)}
    </span>
  );
  const stopButton = (
    <button
      type="button"
      className="vf2-stop"
      onClick={onMainClick}
      title={i18n.t('VOICE_FOLLOW.STOP')}
      aria-label={i18n.t('VOICE_FOLLOW.STOP')}
    >
      <i className="fa fa-stop" aria-hidden="true" />
      {i18n.t('VOICE_FOLLOW.STOP_SHORT')}
    </button>
  );
  // While Ardas is going on: Autopilot is on and holding the Waheguru slide (never "paused").
  const HOLD_ICON = { ardas: 'fa-solid fa-hands-praying', talk: 'fa-solid fa-comment-dots' };
  // The hold takes the place of the pangti: what is going on, what the screen shows, Stop; the
  // possible Shabads fold away under "Choose a Shabad yourself" (the sevadaar keeps control).
  let shabadsTitleKey = currentView ? 'VOICE_FOLLOW.POSSIBLE_NEW' : 'VOICE_FOLLOW.POSSIBLE';
  if (ngHoldView) shabadsTitleKey = 'VOICE_FOLLOW.HOLD_CHOOSE';
  const holdCard = ngHoldView && (
    <section className={`vf2-now vf2-hold is-${ngHoldView}`} role="status" aria-live="polite">
      <div className="vf2-label">
        <span className="vf2-dot is-on" />
        <span className="vf2-label-text">
          {i18n.t(keptView ? 'VOICE_FOLLOW.HOLD_KEPT' : 'VOICE_FOLLOW.HOLD_ON')}
        </span>
      </div>
      <div className="vf2-hold-title">
        <i
          className={`vf2-hold-icon ${HOLD_ICON[ngHoldView] || HOLD_ICON.ardas}`}
          aria-hidden="true"
        />
        {i18n.t(`VOICE_FOLLOW.HOLD_${ngHoldView.toUpperCase()}`)}
      </div>
      <div className="vf2-next-row">
        <div className="vf2-next-line">
          {!keptView && (
            <>
              <span className="vf2-next-mark" aria-hidden="true" />
              {i18n.t('VOICE_FOLLOW.HOLD_ON_SCREEN')}&nbsp;
              <Gurmukhi text={ourSlideSays(slideStrings, miscSlideText)} />
            </>
          )}
        </div>
        {stopButton}
      </div>
    </section>
  );
  // The Shabad the judge is checking as a change, held by the shelf through one-decode wobbles
  // (candidateShelf.js). Never the Shabad on screen itself (under any id) nor a member of the
  // Bani on screen.
  const liveLead =
    currentView &&
    changeCard &&
    changeCard.shabadId !== currentView.id &&
    changeCard.shabadId !== currentShabadIdRef.current &&
    !(curBaniShabadsRef.current && curBaniShabadsRef.current.has(changeCard.shabadId))
      ? changeCard
      : null;
  const changeLabel = 'Changing to';
  // Live board: the current Shabad's calibrated % and the others in contention.
  const boardCur = currentView ? board.find((b) => b.role === 'current') : null;
  let cardStyle = 'rail';
  try {
    cardStyle = window.localStorage.getItem('vf-card-style') || 'rail';
  } catch (e) {
    cardStyle = 'rail';
  }
  const boardPct = (id) => {
    const b = board.find((x) => x.shabadId === id);
    return b ? b.pct : null;
  };
  // A candidate row shows the pangti the engine heard being sung, wherever it falls in
  // the Shabad, so the sevadaar can recognise it at once (as the 8.6 panel did).
  const nameLine = cardLine;
  const curFirst =
    (curProfileRef.current && curProfileRef.current.displayLines
      ? curProfileRef.current.displayLines[0]
      : '') || '';
  const sameAsCurrent = (line) =>
    !!line &&
    ((liveLine && sameCompared(line, liveLine)) || (curFirst && sameCompared(line, curFirst)));
  // The listed cards come from the shelf (publishBoard): held, ordered by confidence and
  // fading there. They are not tied to the hearing strip: a pause does not empty the list.
  const boardOthers = shelf
    .filter((b) => !(currentView && b.shabadId === currentView.id))
    .filter((b) => !(liveLead && b.shabadId === liveLead.shabadId))
    .map((b) => ({ ...b, line: nameLine(b) }))
    .filter((b) => !!b.line)
    // Not hidden for sharing a pangti with the Shabad on screen: a look-alike pangti is often
    // exactly how the next Shabad first shows itself (copies under another id are already
    // kept out by the judge).
    .slice(0, 6);
  const leadLine = liveLead ? nameLine(liveLead) : '';
  // Its percentage: the live board's, else the shelf's held one.
  let leadPct = 0;
  if (liveLead) {
    const onBoard = boardPct(liveLead.shabadId);
    leadPct = onBoard != null ? onBoard : liveLead.pct || 0;
  }
  // A change in progress is the one thing to look at. The same Gurbani under another id is
  // not a change.
  const changing = !!(!ngHoldView && liveLead && leadLine && !sameAsCurrent(leadLine));
  // It is the first row of the list, not a card of its own above it: a card that comes and
  // goes pushes everything below it down and up again while Autopilot runs.
  const shabadRows = changing
    ? [{ ...liveLead, line: leadLine, pct: leadPct, isChange: true }, ...boardOthers]
    : boardOthers;

  // First in the list: the Guru Sahib's name being said, until its slide is up.
  const nameRow =
    nameListed != null && !(isMiscSlide && miscSlideText === guruSlide(nameListed))
      ? nameListed
      : null;

  const heardStrip = (() => {
    // A rolling window: only the last few settled words, newest kept in view.
    const [settled, tentative] = heard ? heard.split('\u0001') : ['', ''];
    // One run of text beside the waveform: the newest words at full strength, the oldest
    // faded (see .vf-ap-heard in _voice-follow.scss).
    const words = [...settled.split(/\s+/).filter(Boolean).slice(-HEARD_SHOW_WORDS), tentative]
      .filter(Boolean)
      .join(' ');
    return words ? (
      <Gurmukhi text={words} />
    ) : (
      <span className="vf2-heard-placeholder">{i18n.t('VOICE_FOLLOW.LISTENING')}</span>
    );
  })();

  const ratingAsk = SHADOW_BUILD && !active && askRating && (
    <div className="vf-rate" role="group" aria-label="How did Khalis Autopilot do?">
      <span>How did Khalis Autopilot do?</span>
      <button type="button" onClick={() => rate('up')} title="Good" aria-label="Good">
        👍
      </button>
      <button type="button" onClick={() => rate('down')} title="Not good" aria-label="Not good">
        👎
      </button>
    </div>
  );

  // Idle: one large mic to start, what Autopilot does, and the microphone it listens
  // through. Running: the Shabad being followed with its confidence, the other possible
  // Shabads, and at the bottom what it hears (beside a small waveform) with Stop.
  const startTitle = i18n.t('VOICE_FOLLOW.START_TITLE');
  // Single display has little room: the mic and "Start Autopilot" are one button there.
  const isSingleDisplay =
    useStoreState((state) => state.userSettings.currentWorkspace) ===
    i18n.t('WORKSPACES.SINGLE_DISPLAY');
  // Microphone blocked by the system: send the sevadaar to its setting, then retry.
  const micSettingsUrl = MIC_SETTINGS_URL[os.platform()];
  const openMicSettings = () => {
    if (micSettingsUrl && shell) shell.openExternal(micSettingsUrl);
  };
  const retryMic = async () => {
    if (await checkMicAccess()) return; // still blocked: stay on this screen
    onMainClick();
  };
  // What the connection guide (opened from the microphone warning) needs: the same picker as the
  // start screen, and Start.
  const connectGuide = {
    mics: mics.list,
    shownMic,
    chosenMic: micId,
    onPickMic: chooseMic,
    onStart: onMainClick,
  };
  // Not listening: the start screen (or the blocked microphone) over a row with the computer check and the
  // help links, and beside them the settings when open (from the gear, SearchPane.jsx, or the check).
  const settingsView = useStoreState((state) => state.app.autopilotSettingsView);
  const setSettingsView = useStoreActions((actions) => actions.app.setAutopilotSettingsView);
  const autopilotView = (
    <div
      className={`vf-autopilot${active ? ' is-active' : ' is-idle is-split'}`}
      data-vf-cards={cardStyle}
    >
      {!active && (
        <>
          <div className="vf-ap-main">
            <AutopilotSettingsToggle />
            <div className="vf-ap-body">
              {micDenied ? (
                <div className="vf-ap-start is-denied">
                  <div className="vf-ap-mic-off" aria-hidden="true">
                    <i className="fa fa-microphone" />
                  </div>
                  <div className="vf-ap-start-text">
                    <div className="vf-ap-start-title">
                      {i18n.t('VOICE_FOLLOW.MIC_DENIED_TITLE')}
                    </div>
                    <div className="vf-ap-start-desc">
                      {i18n.t(MIC_DENIED_DESC[os.platform()] || 'VOICE_FOLLOW.MIC_DENIED_DESC')}
                    </div>
                  </div>
                  <div className="vf-ap-actions">
                    {micSettingsUrl && (
                      <button
                        type="button"
                        className="vf2-switch is-primary"
                        onClick={openMicSettings}
                      >
                        {i18n.t('VOICE_FOLLOW.OPEN_SETTINGS')}
                      </button>
                    )}
                    <button type="button" className="vf2-switch" onClick={retryMic}>
                      {i18n.t('VOICE_FOLLOW.TRY_AGAIN')}
                    </button>
                  </div>
                  {ratingAsk}
                </div>
              ) : (
                <div className="vf-ap-start">
                  <button
                    type="button"
                    className={isSingleDisplay ? 'vf-ap-mic is-pill' : 'vf-ap-mic'}
                    onClick={onMainClick}
                    title={startTitle}
                    aria-label={startTitle}
                  >
                    <i className="fa fa-microphone" aria-hidden="true" />
                    {isSingleDisplay && <span>{startTitle}</span>}
                  </button>
                  <div className="vf-ap-start-text">
                    {!isSingleDisplay && (
                      <div className="vf-ap-start-title">{i18n.t('VOICE_FOLLOW.START_CLICK')}</div>
                    )}
                    <div className="vf-ap-start-desc">{i18n.t('VOICE_FOLLOW.START_DESC')}</div>
                  </div>
                  <MicAdvice label={shownMic ? shownMic.label : ''} guide={connectGuide}>
                    <span className="vf-ap-source-pick">
                      <select
                        value={shownMic ? shownMic.deviceId : ''}
                        title={i18n.t('VOICE_FOLLOW.CHOOSE_MIC')}
                        aria-label={i18n.t('VOICE_FOLLOW.CHOOSE_MIC')}
                        onChange={(e) => chooseMic(e.target.value)}
                      >
                        {!shownMic && (
                          <option value="">{i18n.t('VOICE_FOLLOW.DEFAULT_MIC')}</option>
                        )}
                        {mics.list.map((d) => (
                          <option key={d.deviceId} value={d.deviceId}>
                            {d.label || i18n.t('VOICE_FOLLOW.DEFAULT_MIC')}
                          </option>
                        ))}
                      </select>
                    </span>
                  </MicAdvice>
                  <HwCard onOpen={() => setSettingsView('advanced')} />
                  <ModelDownload />
                  {status === 'error' && <div className="vf-status">{statusText}</div>}
                  {ratingAsk}
                </div>
              )}
            </div>
            <div className="vf-ap-foot">
              <HelpLinks />
            </div>
          </div>
          {settingsView && <AutopilotSettingsPanel view={settingsView} onView={setSettingsView} />}
        </>
      )}

      {active && modelDownload && (
        <div className="vf2-body is-model">
          <ModelDownload starting>
            <div className="vf-model-stop">{stopButton}</div>
          </ModelDownload>
        </div>
      )}

      {active && !modelDownload && (
        <div className={`vf2-body${shabadRows.length === 0 && nameRow == null ? ' is-quiet' : ''}`}>
          {presenceView && !ngHoldView && (
            <PresenceCheck
              state={presenceView}
              onYes={() => answerPresence('yes')}
              onFix={() => answerPresence('fix')}
              onSearch={() => {
                setPresenceView('');
                setAutopilotEnabled(false);
              }}
              onClose={() => setPresenceView('')}
            />
          )}
          {holdCard}
          <>
            <section
              key={beat}
              hidden={!!ngHoldView}
              className={`vf2-now${currentView ? ' is-following' : ' is-searching'}${
                boardCur ? ` lvl-${pctLevel(boardCur.pct)}` : ''
              }${beat ? ' is-beat' : ''}`}
              style={boardCur ? pctVars(boardCur.pct) : undefined}
            >
              <div className="vf2-label" aria-live="polite">
                <span className={`vf2-dot ${currentView ? 'is-on' : 'is-seeking'}`} />
                <span className="vf2-label-text">{currentView ? currentLabel : 'Finding'}</span>
                {boardCur && <LivePct value={boardCur.pct} />}
              </div>
              <div
                className={`vf2-line${lineExpanded ? ' is-expanded' : ''}`}
                key={liveLine || 'none'}
                role="button"
                tabIndex={0}
                title={lineExpanded ? 'Click to show on one line' : 'Click to show the full line'}
                onClick={() => setLineExpanded((v) => !v)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') setLineExpanded((v) => !v);
                }}
              >
                {liveLine ? <Gurmukhi text={liveLine} /> : i18n.t('VOICE_FOLLOW.LISTENING')}
                {liveLine && <LineTranslit text={liveLine} />}
              </div>
              {/* The next pangti (marked by a thin grey bar) and Stop share one row, so Stop
                  sits near the top of the panel without adding a line. */}
              <div className="vf2-next-row">
                {nextLine && (
                  <div className="vf2-next-line" title={i18n.t('VOICE_FOLLOW.NEXT')}>
                    <span className="vf2-next-mark" aria-hidden="true" />
                    <NextPangti text={nextLine} />
                  </div>
                )}
                {/* On the last pangti there is no next one: a quiet "End of Shabad" (or
                    "End of Bani") takes its place instead of an empty gap. */}
                {!nextLine && atEnd && (
                  <div className="vf2-next-line is-end">
                    <span className="vf2-next-mark" aria-hidden="true" />
                    {i18n.t(
                      curBaniShabadsRef.current
                        ? 'VOICE_FOLLOW.END_OF_BANI'
                        : 'VOICE_FOLLOW.END_OF_SHABAD',
                    )}
                  </div>
                )}
                {!nextLine && !atEnd && <span className="vf2-next-line is-empty" />}
                {stopButton}
              </div>
              {boardCur && <LiveBar value={boardCur.pct} />}
            </section>

            <section
              className={`vf2-shabads${ngHoldView ? ` is-folded${holdListOpen ? ' is-open' : ''}` : ''}`}
              aria-live="polite"
            >
              <div
                className="vf2-shabads-head"
                {...(ngHoldView
                  ? {
                      role: 'button',
                      tabIndex: 0,
                      'aria-expanded': holdListOpen,
                      onClick: () => setHoldListOpen((v) => !v),
                      onKeyDown: (e) => {
                        if (e.key === 'Enter' || e.key === ' ') setHoldListOpen((v) => !v);
                      },
                    }
                  : {})}
              >
                {ngHoldView && (
                  <i className="fa-solid fa-chevron-right vf2-fold-mark" aria-hidden="true" />
                )}
                <span className="vf2-shabads-title">{i18n.t(shabadsTitleKey)}</span>
                {shabadRows.length > 0 && (
                  <span className="vf2-shabads-count">{shabadRows.length}</span>
                )}
                {changing && (
                  <span className="vf2-change-tag">
                    <span className="vf2-dot is-seeking" />
                    {changeLabel}
                  </span>
                )}
              </div>
              {nameRow != null && (
                <div className="vf2-shabad-row is-change is-name">
                  <span className="vf2-cand-line">
                    <Gurmukhi text={guruSlide(nameRow)} />
                  </span>
                  <span className="vf2-name-tag">{i18n.t('VOICE_FOLLOW.NAME_SLIDE')}</span>
                  <button
                    type="button"
                    className="vf2-switch"
                    onClick={() => pickName(nameRow)}
                    title={i18n.t('VOICE_FOLLOW.NAME_SHOW_TIP')}
                  >
                    {i18n.t('VOICE_FOLLOW.NAME_SHOW')}
                  </button>
                </div>
              )}
              {shabadRows.length === 0 && nameRow == null && (
                <div className="vf2-empty">
                  {i18n.t(currentView ? 'VOICE_FOLLOW.NONE_NOW' : 'VOICE_FOLLOW.LISTENING_HINT')}
                </div>
              )}
              {shabadRows.map((c, i) => (
                <div
                  className={`vf2-shabad-row${c.fading ? ' is-fading' : ''}${
                    c.isChange ? ' is-change' : ''
                  }`}
                  key={c.shabadId}
                >
                  <span className="vf2-cand-line">
                    <MarkedLine line={c.line} keys={heardKeys} />
                    <LineTranslit text={c.line} />
                  </span>
                  {!c.isChange && <LiveBar value={c.pct} />}
                  <LivePct value={c.pct} />
                  <button
                    type="button"
                    className={`vf2-switch${i === 0 ? ' is-primary' : ''}`}
                    onClick={() =>
                      pickCandidate(c.isChange ? c : { ...c, pos: changing ? i - 1 : i })
                    }
                    title={i18n.t(
                      currentView ? 'VOICE_FOLLOW.SWITCH_TIP' : 'VOICE_FOLLOW.OPEN_TIP',
                    )}
                  >
                    {i18n.t(currentView ? 'VOICE_FOLLOW.SWITCH' : 'VOICE_FOLLOW.OPEN')}
                  </button>
                </div>
              ))}
            </section>
          </>
          {(hiddenRun || (status !== 'listening' && !detecting)) && (
            <div className="vf-status">{statusText}</div>
          )}
        </div>
      )}

      {active && !modelDownload && (
        <div className="vf-ap-bar">
          <div className="vf-ap-heard" title={i18n.t('VOICE_FOLLOW.HEARING_TIP')}>
            <VoiceWave
              stream={micStream}
              isRecording={active}
              autoStopSeconds={null}
              showDuration={false}
              placeholder={null}
              fill
              width={120}
              height={20}
              barWidth={3}
              barGap={4}
              barColor="currentColor"
              className="vf-ap-wave"
            />
            <span className="vf2-heard-text" ref={heardBoxRef}>
              {heardStrip}
            </span>
          </div>
          {volumeLabel}
        </div>
      )}
    </div>
  );

  return autopilotSlot ? createPortal(autopilotView, autopilotSlot) : null;
};

export default VoiceFollow;
