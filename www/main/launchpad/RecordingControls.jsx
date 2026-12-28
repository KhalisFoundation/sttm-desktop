import React, { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import PropTypes from 'prop-types';
import { ipcRenderer } from 'electron';
import { useStoreState, useStoreActions } from 'easy-peasy';

import { useKeys, useRecordingState, useUploadStatus } from '../common/hooks';
import {
  MIC_WARN,
  micKind,
  useInputLevel,
  LevelMeter,
  inputConstraints,
} from '../common/mic-check';

const HEARD_TEXT = { true: 'Hearing it', null: 'Listening', false: 'No sound' };
// Inputs that are probably the wrong one (kinds from common/mic-check): their note is red.
const WRONG_KINDS = ['webcam', 'phone', 'bluetooth', 'virtual'];

// What is being recorded (the folder under sttm-data/<private|public>/ in Azure):
// [kind, name in the Record card, icon, example, short name on the record bar, line under it in
// the dropdown].
// Kirtan - Sangati keeps akhand_kirtan (it was "Sangat Kirtan"), and Paath - Sangati keeps
// sangat_paath (it was "Sangat Paath"), so the recordings already uploaded stay where they are.
const KINDS = [
  [
    'paath',
    'Paath',
    'fa-book',
    'One person reciting: Japji Sahib Ji, Sukhmani Sahib Ji, Sehaj Paath',
    'Paath',
    'One person reciting, e.g. Japji Sahib Ji, Sehaj Paath',
  ],
  [
    'kirtan',
    'Kirtan',
    'fa-music',
    'Shabad Kirtan by Ragi Singhs, and Bani sung as Kirtan: Asa Di Vaar, Kirtan Roopi Rehras Sahib',
    'Kirtan',
    'By Ragi Singhs, e.g. a Shabad, Asa Di Vaar',
  ],
  [
    'sangat_paath',
    'Paath - Sangati',
    'fa-users',
    'The sangat recites together: Sukhmani Sahib Ji or Nitnem read together',
    'Paath - Sangati',
    'The sangat recites together, e.g. Nitnem',
  ],
  [
    'akhand_kirtan',
    'Kirtan - Sangati',
    'fa-refresh',
    'The sangat sings together: AKJ Kirtan, Dodra',
    'Kirtan - Sangati',
    'The sangat sings together, e.g. AKJ, Dodra',
  ],
  [
    'raag_darbar',
    'Kirtan - Raag Darbar',
    'fa-volume-up',
    'Kirtan sung in raag, long drawn-out singing: a Raag Darbar programme',
    'Kirtan - Raag Darbar',
    'Kirtan in raag, e.g. a Raag Darbar programme',
  ],
];
const { uploadLine } = require('../data-recording/upload-queue');

const DOUBLE_PRESS_MS = 700;
const DEVICE_KEY = 'sttm-data-mic-device'; // the input chosen on this PC (useAudioRecorder reads it)

const savedDevice = () => {
  try {
    return window.localStorage.getItem(DEVICE_KEY);
  } catch (_) {
    return null;
  }
};

// The computer's audio inputs, e.g. 'MacBook Pro Microphone', 'USB Audio CODEC'.
const listInputs = async () => {
  try {
    const devices = await navigator.mediaDevices.enumerateDevices();
    return devices
      .filter((d) => d.kind === 'audioinput' && d.deviceId !== 'communications')
      .map((d) => ({
        id: d.deviceId,
        label: (d.label || 'Microphone').replace(/^Default - (.*)$/, 'System default ($1)'),
      }));
  } catch (_) {
    return [];
  }
};

// Auto-record setup only: the Gurdwara Sahib has more than one kind of diwan.
const VARIES = ['other', 'It varies', 'fa-random', 'Different kinds of diwan here'];

const VIS = [
  [
    'private',
    'fa-lock',
    'Private',
    'Not livestreamed or posted anywhere. The most valuable; never trained on.',
  ],
  ['public', 'fa-globe', 'Public', 'Livestreamed or posted (YouTube, Instagram, Facebook...).'],
];

// That this computer has been set up (the Record card was answered once, with the input). After
// that the card opens only from the settings button; what is recorded and Private or Public are
// still asked for every recording, as before, in the two dropdowns on the bar.
const SETUP_KEY = 'sttm-data-last-setup';
const savedSetup = () => {
  try {
    const s = JSON.parse(window.localStorage.getItem(SETUP_KEY) || 'null');
    return s && KINDS.some(([v]) => v === s.kind) ? { kind: s.kind } : null;
  } catch (_) {
    return null;
  }
};
const saveSetup = (s) => {
  try {
    window.localStorage.setItem(SETUP_KEY, JSON.stringify(s));
  } catch (_) {
    /* not remembered: the Record card asks again next time */
  }
};

// Settings shows whether Auto-record is on: tell it whenever that may have changed.
const tellSettings = () => window.dispatchEvent(new Event('sttm-data-auto-changed'));

// A dropdown on the record bar: the button shows what is chosen, the menu lists the choices.
// options: [{ value, label, icon, title }]. Arrow keys, Enter and Escape work in the menu and go
// no further (the app's own arrow keys move between pangtis).
const BarDropdown = ({
  name,
  options,
  value,
  placeholder,
  question,
  locked,
  onPick,
  onCancel,
  open,
  setOpen,
}) => {
  const rootRef = useRef(null);
  const chosen = options.find((o) => o.value === value);
  const isOpen = open === name;
  useEffect(() => {
    if (!isOpen) return undefined;
    const away = (e) => {
      if (rootRef.current && !rootRef.current.contains(e.target)) {
        setOpen(null);
        onCancel();
      }
    };
    document.addEventListener('mousedown', away);
    const items = rootRef.current.querySelectorAll('.rec-dd-item');
    const at = options.findIndex((o) => o.value === value) + 1; // 0: the 'not chosen' row
    if (items[at]) items[at].focus();
    return () => document.removeEventListener('mousedown', away);
  }, [isOpen]);
  const onKey = (e) => {
    if (!isOpen) return;
    const items = [...rootRef.current.querySelectorAll('.rec-dd-item')];
    const at = items.indexOf(document.activeElement);
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      const step = e.key === 'ArrowDown' ? 1 : -1;
      items[(at + step + items.length) % items.length].focus();
    } else if (e.key === 'Escape') {
      setOpen(null);
      onCancel();
      // Focus leaves the bar, so the pangti arrows, Space and R work again at once.
      if (document.activeElement) document.activeElement.blur();
    } else if (e.key !== 'Enter' && e.key !== ' ' && e.key !== 'Tab') {
      return;
    }
    if (e.key !== 'Enter' && e.key !== ' ') e.preventDefault();
    e.stopPropagation(); // not R (Record) and not the pangti arrows
  };
  return (
    <div
      className={`rec-dd rec-dd-${name}${isOpen ? ' open' : ''}`}
      ref={rootRef}
      onKeyDown={onKey}
    >
      <button
        type="button"
        className={`rec-dd-btn${chosen ? '' : ' empty'}`}
        aria-haspopup="listbox"
        aria-expanded={isOpen}
        title={chosen ? chosen.title : question}
        onClick={(e) => {
          if (isOpen) {
            onCancel();
            e.currentTarget.blur(); // closed: the app's keys work again
          }
          setOpen(isOpen ? null : name);
        }}
      >
        {chosen && <i className={`fa ${chosen.icon}`} />}
        <span className="rec-dd-label">{chosen ? chosen.label : placeholder}</span>
        <i className="fa fa-caret-down caret" />
      </button>
      {isOpen && (
        <div className="rec-dd-menu" role="listbox" aria-label={question}>
          {/* The default: nothing chosen yet. Picking it clears the choice; a recording always
              has one, so not while recording. */}
          <button
            type="button"
            role="option"
            aria-selected={!chosen}
            className={`rec-dd-item rec-dd-none disable-kb-shortcuts${chosen ? '' : ' on'}`}
            disabled={locked}
            title={locked ? 'A recording always has one: pick another to switch' : 'Not chosen yet'}
            onClick={() => {
              setOpen(null);
              onPick(null);
            }}
          >
            <i className="fa fa-question-circle-o" />
            {question}
          </button>
          {options.map((o) => (
            <button
              key={o.value}
              type="button"
              role="option"
              aria-selected={o.value === value}
              className={`rec-dd-item disable-kb-shortcuts${o.value === value ? ' on' : ''}`}
              title={o.title}
              onClick={() => {
                setOpen(null);
                onPick(o.value);
              }}
            >
              <i className={`fa ${o.icon}`} />
              <span className="rec-dd-text">
                {o.label}
                {o.hint && <small>{o.hint}</small>}
              </span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
};

BarDropdown.propTypes = {
  name: PropTypes.string.isRequired,
  options: PropTypes.arrayOf(PropTypes.object).isRequired,
  value: PropTypes.string,
  placeholder: PropTypes.string.isRequired,
  question: PropTypes.string.isRequired,
  locked: PropTypes.bool,
  onPick: PropTypes.func.isRequired,
  onCancel: PropTypes.func.isRequired,
  open: PropTypes.string,
  setOpen: PropTypes.func.isRequired,
};

// The quick sound check before a recording starts (the Record card has its own, live): listens to
// the input as it will be recorded, the way the card's check does (louder than -50 dB). Resolves
// true as soon as anything is heard, false after ms of silence or when the input cannot be opened.
// The microphone is always closed again.
const SOUND_CHECK_MS = 2000;
const probeSound = (deviceId, ms = SOUND_CHECK_MS) =>
  new Promise((resolve) => {
    let done = false;
    let stream = null;
    let ctx = null;
    let timer = null;
    let limit = null;
    const finish = (heard) => {
      if (done) return;
      done = true;
      clearInterval(timer);
      clearTimeout(limit);
      if (stream) stream.getTracks().forEach((t) => t.stop());
      if (ctx) ctx.close().catch(() => {});
      resolve(heard);
    };
    limit = setTimeout(() => finish(false), ms);
    (async () => {
      try {
        const { audio } = await inputConstraints(deviceId);
        const opened = await navigator.mediaDevices.getUserMedia({ audio });
        if (done) {
          opened.getTracks().forEach((t) => t.stop()); // the check already ended
          return;
        }
        stream = opened;
        ctx = new AudioContext();
        const analyser = ctx.createAnalyser();
        analyser.fftSize = 1024;
        ctx.createMediaStreamSource(stream).connect(analyser);
        const buf = new Float32Array(analyser.fftSize);
        timer = setInterval(() => {
          analyser.getFloatTimeDomainData(buf);
          let peak = 0;
          for (let i = 0; i < buf.length; i += 1) peak = Math.max(peak, Math.abs(buf[i]));
          if (20 * Math.log10(peak || 1e-6) > -50) finish(true);
        }, 50);
      } catch (_) {
        finish(false);
      }
    })();
  });

// A silent input: Record pressed again within this time records anyway (as the card's 'Record
// anyway'); after it, Record checks again.
const SILENT_ANYWAY_MS = 20000;

const fmt = (s) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;

// STTM Data recording bar (its own row under the workspace bar): pick what is being recorded, then
// Record / Stop. The Record card (the first time, and from the settings button) also asks for the
// input and Private (not online anywhere: the most valuable, kept for fair testing, never trained on) or
// Public (livestreamed or shared: used for training). A short welcome card
// with the consent and the Gurdwara Sahib name (required) shows when the app opens, until given.
const RecordingControls = ({ refreshKey, searchRef }) => {
  // STTM Data build: recording is always on (no Voice Autopilot in this build).
  const { dataRecording } = useStoreState((state) => state.userSettings);
  // Single Display minimized: the workspace bar is out of the way, and so is this row.
  const { minimizedBySingleDisplay } = useStoreState((state) => state.navigator);
  const { setDataRecording } = useStoreActions((actions) => actions.userSettings);
  useEffect(() => {
    if (dataRecording !== true) setDataRecording(true);
  }, [dataRecording]);
  const enabled = true;
  const isRecording = useRecordingState();
  const uploads = useUploadStatus();
  const [prefs, setPrefs] = useState(null);
  const [kind, setKind] = useState(null);
  // What the next recording is: asked for every recording, so empty again after each one ends.
  const [barKind, setBarKind] = useState(null);
  // Private or Public for the next recording: asked for every recording, so it is empty again
  // after each one ends.
  const [barVis, setBarVis] = useState(null);
  // Record was pressed before Private or Public was answered: it starts as soon as it is.
  const pendingStartRef = useRef(false);
  // The Record card was opened from the settings button (its button saves) or by Record.
  const [cardForSettings, setCardForSettings] = useState(false);
  const [kindChoice, setKindChoice] = useState(null);
  const [openMenu, setOpenMenu] = useState(null); // which record bar dropdown is open
  // The quick sound check before Record starts: null, { kind: 'checking' }, or
  // { kind: 'silent', device, label, at } (Record again records anyway).
  const [soundNote, setSoundNote] = useState(null);
  useEffect(() => {
    if (!soundNote || soundNote.kind !== 'silent') return undefined;
    const t = setTimeout(() => setSoundNote(null), SILENT_ANYWAY_MS);
    return () => clearTimeout(t);
  }, [soundNote]);
  // The right end of the workspace bar (next to the Voice Autopilot mic chip), when it is there.
  const [slot, setSlot] = useState(null);
  const [visibility, setVisibility] = useState(null); // of the recording being made
  const [askVis, setAskVis] = useState(false);
  const [choice, setChoice] = useState(null);
  const [inputs, setInputs] = useState([]);
  const [device, setDevice] = useState('default');
  // Start was pressed once while the input was silent: the next press records anyway.
  const [silentOk, setSilentOk] = useState(false);
  const [recDevice, setRecDevice] = useState(null); // the input being recorded from
  // The card is used two ways. 'once': Record was pressed, for this diwan. 'auto': the one-time
  // setup of Auto-record every diwan, opened from Settings > Recording Settings; recording then
  // starts by itself whenever STTM opens.
  const [mode, setMode] = useState('once');
  const [alwaysOn, setAlwaysOn] = useState(false); // this recording is an Auto-record one
  const [armed, setArmed] = useState(false); // Auto-record is on, waiting for the first pangti
  const autoStartedRef = useRef(false);
  const isRecordingRef = useRef(false);
  const startPressRef = useRef(0); // when Record was last pressed to start
  const startingRef = useRef(false); // Record was pressed and has not started yet
  isRecordingRef.current = isRecording;
  const [welcome, setWelcome] = useState(false);
  const [startAfter, setStartAfter] = useState(false);
  const [gurdwara, setGurdwara] = useState('');
  const [startedAt, setStartedAt] = useState(null);
  const [now, setNow] = useState(Date.now());
  const welcomedRef = useRef(false); // the welcome card opens by itself once per launch
  // Live level: in the Record card for the chosen input, and while recording (Silent warning).
  const cardDevice = inputs.some((d) => d.id === device) ? device : (inputs[0] || {}).id;
  const cardLevel = useInputLevel(cardDevice, enabled && askVis && inputs.length > 0);
  const recLevel = useInputLevel(recDevice, enabled && isRecording && recDevice !== null);
  useEffect(() => {
    if (cardLevel.heard === true) setSilentOk(false); // sound came back: ask again next time
  }, [cardLevel.heard]);

  useEffect(() => {
    if (prefs) setSlot(document.querySelector('.workspace-bar-right'));
  }, [prefs]);

  useEffect(() => {
    if (!enabled) return;
    ipcRenderer.invoke('get-recording-settings').then((p) => {
      setPrefs(p);
      setGurdwara(p.gurdwaraName || '');
      // Asked once per launch until there is both the OK and the Gurdwara Sahib's name.
      if ((!p.consentGiven || !p.gurdwaraName) && !welcomedRef.current) setWelcome(true);
      welcomedRef.current = true;
    });
  }, [refreshKey, enabled]);

  // Switched off in Settings: stop any recording (it is kept and uploaded) and close the cards.
  useEffect(() => {
    if (enabled) return;
    if (isRecording) ipcRenderer.send('toggle-recording', {});
    setAskVis(false);
    setWelcome(false);
  }, [enabled]);

  // Auto-record is set up: start by itself, once per launch, a moment after the app has opened.
  useEffect(() => {
    if (
      !prefs ||
      !prefs.always ||
      !prefs.consentGiven ||
      !prefs.gurdwaraName ||
      autoStartedRef.current
    ) {
      return undefined;
    }
    const t = setTimeout(() => {
      autoStartedRef.current = true;
      if (isRecordingRef.current) return;
      const a = prefs.always;
      setKind(a.kind);
      setVisibility(a.visibility);
      setRecDevice(savedDevice() || 'default');
      ipcRenderer.send('toggle-recording', {
        kind: a.kind,
        visibility: a.visibility,
        mic: a.mic,
        micLabel: a.micLabel,
        always: true,
      });
    }, 4000);
    return () => clearTimeout(t);
  }, [prefs]);

  useEffect(() => {
    const onToggle = (_e, state) => {
      startingRef.current = false;
      if (state.isRecording) setSoundNote(null);
      if (!state.isRecording) {
        setBarKind(null); // the next recording is asked again
        setBarVis(null);
        pendingStartRef.current = false;
      }
      setStartedAt(state.isRecording ? state.startedAt : null);
      setAlwaysOn(Boolean(state.isRecording && state.always));
      setArmed(Boolean(state.armed));
      if (state.isRecording && state.always) {
        // Started by the first pangti, with the answers from the Auto-record setup.
        setKind(state.kind);
        setVisibility(state.visibility);
      }
    };
    const onArm = (_e, state) => setArmed(Boolean(state.armed));
    // Kind or Private/Public changed while recording: a new recording has taken over.
    const onSwitched = (_e, state) => {
      setKind(state.kind);
      setVisibility(state.visibility);
      setStartedAt(state.startedAt);
      // 'It varies' (Auto-record) is not on the bar and is never kept as what Record starts.
      if (KINDS.some(([v]) => v === state.kind)) {
        setBarKind(state.kind);
        if (savedSetup()) saveSetup({ kind: state.kind });
      }
    };
    ipcRenderer.on('recording-toggle', onToggle);
    ipcRenderer.on('recording-arm', onArm);
    ipcRenderer.on('recording-switched', onSwitched);
    return () => {
      ipcRenderer.removeListener('recording-toggle', onToggle);
      ipcRenderer.removeListener('recording-arm', onArm);
      ipcRenderer.removeListener('recording-switched', onSwitched);
    };
  }, []);

  useEffect(() => {
    if (!isRecording) return undefined;
    setNow(Date.now());
    const t = setInterval(() => setNow(Date.now()), 500);
    return () => clearInterval(t);
  }, [isRecording]);

  // Not recording: the upload note ("Uploaded 3 min ago") still has to move on.
  useEffect(() => {
    if (isRecording || !uploads.lastOkAt) return undefined;
    setNow(Date.now());
    const t = setInterval(() => setNow(Date.now()), 30000);
    return () => clearInterval(t);
  }, [isRecording, uploads.lastOkAt]);

  // The Record card: the first recording on this computer, or opened again from the settings
  // button. Its answers are filled in from last time, with the kind lit on the bar.
  const askThenStart = (nextMode = 'once') => {
    setMode(nextMode);
    const recording = isRecordingRef.current;
    const litVis = recording ? visibility : barVis;
    setChoice(nextMode === 'once' ? litVis || null : null);
    const litKind = recording ? kind : barKind;
    const realKind = (k) => (KINDS.some(([v]) => v === k) ? k : null); // not 'It varies'
    setKindChoice(nextMode === 'once' ? realKind(litKind) : null);
    setSilentOk(false);
    const saved = savedDevice();
    // While recording, the card starts on the input in use, so Save changes nothing it is not told.
    setDevice(recording && recDevice ? recDevice : saved || 'default');
    listInputs().then((list) => {
      setInputs(list);
      // Nothing chosen on this PC yet: start on the mixer when there is one.
      const mixer = list.find((d) => micKind(d.label) === 'mixer');
      if (!recording && !saved && mixer) setDevice(mixer.id);
    });
    setAskVis(true);
  };

  const startWith = (k, vis) => {
    const chosen = inputs.find((d) => d.id === device) || inputs[0];
    const chosenId = chosen ? chosen.id : 'default';
    if (mode === 'once' && KINDS.some(([v]) => v === k)) {
      saveSetup({ kind: k });
      setBarKind(k);
    }
    try {
      window.localStorage.setItem(DEVICE_KEY, chosenId);
    } catch (_) {
      /* not remembered: asked again next time */
    }
    setAskVis(false);
    if (mode === 'once') {
      setSoundNote(null); // a warning about the old input no longer applies
      const pickedLabel = chosen ? chosen.label : '';
      // Auto-record keeps its own copy of the input (written with each recording), and holds its
      // microphone open between diwans: both follow the input chosen here (no-ops when unchanged).
      ipcRenderer.send('set-recording-input', { mic: micKind(pickedLabel), micLabel: pickedLabel });
    }
    // From the settings button with nothing recording: the answers are kept, nothing starts.
    if (cardForSettings && !isRecordingRef.current && mode === 'once') {
      setBarVis(vis);
      setRecDevice(chosenId); // Auto-record's next recording is watched on this input
      // Auto-record's open microphone follows now (a recording that starts swaps it itself).
      window.dispatchEvent(new Event('sttm-data-input-changed'));
      return;
    }
    const label = chosen ? chosen.label : '';
    const answers = {
      kind: k,
      visibility: vis,
      mic: micKind(label), // inferred from the input's name
      micLabel: label,
    };
    // Opened from the settings button while recording. Same input: the audio carries straight on
    // into the new recording (nothing happens when nothing changed). The input in use unplugged
    // and another shown instead: that one is not the same input, so the recording restarts on it.
    const switching = mode === 'once' && isRecordingRef.current;
    if (switching && chosenId === recDevice) {
      ipcRenderer.send('switch-recording', { kind: k, visibility: vis });
      return;
    }
    setKind(k);
    setVisibility(vis);
    setRecDevice(chosenId);
    if (switching) {
      ipcRenderer.send('restart-recording', answers);
      return;
    }
    ipcRenderer.send('toggle-recording', { ...answers, always: mode === 'auto', start: true });
    if (mode === 'auto') {
      autoStartedRef.current = true; // it is running now; nothing more to start this launch
      ipcRenderer.invoke('get-recording-settings').then(setPrefs).then(tellSettings);
    }
  };

  const closeCard = () => {
    setAskVis(false);
    if (mode === 'auto') tellSettings();
  };

  // Start with the kind and Private/Public answered on the bar and the input used last. Only when that input is gone (unplugged) does the card open to pick another.
  const startNow = (k, vis) => {
    const saved = savedDevice() || 'default';
    startingRef.current = true;
    startPressRef.current = Date.now();
    // Record pressed again after a 'No sound' warning for this input: record anyway.
    const anyway =
      soundNote &&
      soundNote.kind === 'silent' &&
      soundNote.device === saved &&
      Date.now() - soundNote.at < SILENT_ANYWAY_MS;
    listInputs().then(async (list) => {
      // Auto-record's first pangti started a recording meanwhile: this start is not a Stop.
      if (isRecordingRef.current) {
        startingRef.current = false;
        return;
      }
      const chosen = saved === 'default' ? list[0] : list.find((d) => d.id === saved);
      if (!chosen && saved !== 'default') {
        startingRef.current = false;
        setCardForSettings(false);
        askThenStart();
        return;
      }
      const label = chosen ? chosen.label : '';
      if (!anyway) {
        // The quick sound check: starts at once when the input hears anything.
        setSoundNote({ kind: 'checking' });
        const heard = await probeSound(saved);
        if (isRecordingRef.current) {
          setSoundNote(null);
          startingRef.current = false;
          return;
        }
        if (!heard) {
          setSoundNote({
            kind: 'silent',
            device: saved,
            label: label || 'this input',
            at: Date.now(),
          });
          startingRef.current = false;
          return;
        }
      }
      setSoundNote(null);
      saveSetup({ kind: k });
      setBarKind(k);
      setMode('once');
      setKind(k);
      setVisibility(vis);
      setRecDevice(saved);
      ipcRenderer.send('toggle-recording', {
        kind: k,
        visibility: vis,
        mic: micKind(label),
        micLabel: label,
        always: false,
        start: true, // only ever starts: main ignores it when a recording is already running
      });
      // Main never answered (it refused the start): Record must not stay blocked.
      setTimeout(() => {
        startingRef.current = false;
      }, 3000);
    });
  };

  const toggle = () => {
    if (!enabled || !prefs) return;
    // A second press right after Record is a double press, not a Stop. Timed from the press itself:
    // the screen can still say 'not recording' just after the recording has started.
    if (Date.now() - startPressRef.current < DOUBLE_PRESS_MS) return;
    // R with the Record card or the welcome card open (also during a recording), or pressed twice.
    if (askVis || welcome || startingRef.current) return;
    if (isRecording) {
      ipcRenderer.send('toggle-recording', {});
      return;
    }
    if (!prefs.consentGiven || !prefs.gurdwaraName) {
      setCardForSettings(false);
      setStartAfter('once');
      setWelcome(true);
      return;
    }
    const last = savedSetup();
    if (!last) {
      setCardForSettings(false);
      askThenStart(); // the first recording on this computer: the Record card sets it up
      return;
    }
    // What is recorded and Private or Public are asked for every recording: Record opens the
    // dropdown still unanswered, and the recording starts as soon as both are.
    if (!barKind || !barVis || minimizedBySingleDisplay) {
      if (minimizedBySingleDisplay) {
        // The options row is hidden here: the Record card asks (and checks the sound) instead.
        setCardForSettings(false);
        askThenStart();
        return;
      }
      pendingStartRef.current = true;
      setOpenMenu(barKind ? 'vis' : 'kind');
      return;
    }
    startNow(barKind, barVis);
  };

  // Record is waiting for an answer: start, or ask the other one.
  const answered = (k, v) => {
    if (!pendingStartRef.current) return;
    if (k && v) {
      pendingStartRef.current = false;
      startNow(k, v);
    } else {
      setOpenMenu(k ? 'vis' : 'kind');
    }
  };

  // A kind on the record bar. While recording, a different kind ends this recording and starts
  // a new one of it straight away (no gap in the audio); otherwise it is what Record starts next.
  const pickKind = (k) => {
    if (isRecording) {
      if (k && k !== kind) ipcRenderer.send('switch-recording', { kind: k });
      return; // the bar follows on 'recording-switched'
    }
    setBarKind(k);
    if (!k) pendingStartRef.current = false; // cleared: Record stops waiting
    answered(k, barVis);
  };

  // Private or Public on the record bar: the same rule as the kinds. A recording is one or the
  // other from start to end, so changing it while recording starts a new recording.
  const pickVis = (v) => {
    if (isRecording) {
      if (v && v !== visibility) ipcRenderer.send('switch-recording', { visibility: v });
      return;
    }
    setBarVis(v);
    if (!v) pendingStartRef.current = false;
    answered(barKind, v);
  };

  // The settings button beside Record: the same Record card, to change the kind, Private/Public
  // or the input.
  const openSettings = () => {
    if (!enabled || !prefs) return;
    if (!prefs.consentGiven || !prefs.gurdwaraName) {
      setCardForSettings(true); // the Record card after the welcome card saves, it does not record
      setStartAfter('once');
      setWelcome(true);
      return;
    }
    setCardForSettings(true);
    askThenStart();
  };

  // Settings > Recording Settings > Auto-record every diwan was switched on: do its setup now.
  const toggleRef = useRef(null);
  toggleRef.current = { prefs, isRecording, askThenStart };
  useEffect(() => {
    const onSetup = () => {
      const cur = toggleRef.current;
      if (!cur.prefs) return;
      if (cur.isRecording) ipcRenderer.send('toggle-recording', {}); // kept and uploaded
      if (!cur.prefs.consentGiven || !cur.prefs.gurdwaraName) {
        setStartAfter('auto');
        setWelcome(true);
        return;
      }
      cur.askThenStart('auto'); // this render's: it reads the input in use, not the first render's
    };
    window.addEventListener('sttm-data-auto-setup', onSetup);
    return () => window.removeEventListener('sttm-data-auto-setup', onSetup);
  }, []);

  const agree = () => {
    if (!gurdwara.trim()) return; // the name is required: every recording is filed under it
    ipcRenderer
      .invoke('save-recording-settings', { gurdwaraName: gurdwara.trim() })
      .then(() => ipcRenderer.invoke('give-recording-consent'))
      .then((next) => {
        setPrefs(next);
        setWelcome(false);
        if (startAfter) askThenStart(startAfter);
        setStartAfter(false);
      });
  };

  const handleKey = (event) => {
    if (event.repeat) return; // R held down
    if (searchRef && searchRef.current && document.activeElement === searchRef.current) return;
    toggle();
  };
  useKeys('KeyR', 'single', handleKey);

  if (!enabled || !prefs) return null;
  // The Record card opened from the settings button with nothing recording: it only saves.
  const onlySaves = cardForSettings && !isRecording && mode === 'once';
  // Whether the recording is online yet, always in view: nobody should have to guess, or find
  // out the next day, that a recording never left the laptop. Clicking it opens the folder where
  // recordings wait on this computer.
  const line = uploadLine(uploads, {
    recording: isRecording,
    now,
    partMinutes: prefs.partMinutes || 10,
    since: startedAt || 0,
  });
  const uploadNote = line && (
    <button
      type="button"
      className={`upload-note ${line.tone}`}
      title={line.title}
      onClick={() => ipcRenderer.invoke('open-recordings-folder')}
    >
      <i
        className={`fa ${
          { ok: 'fa-check-circle', wait: 'fa-exclamation-triangle', plain: 'fa-cloud-upload' }[
            line.tone
          ]
        }`}
      />{' '}
      {line.text}
    </button>
  );

  const litKind = isRecording ? kind : barKind;
  const litVis = isRecording ? visibility : barVis;
  const switchNote = (name) =>
    isRecording ? ` · picking another ends this recording and starts a new ${name} one` : '';
  const kindOptions = KINDS.map(([v, label, icon, eg, short, hint]) => ({
    value: v,
    label: short,
    hint, // what it is, with an example, under the name
    icon,
    title: `${label}: ${eg}${v === litKind ? '' : switchNote(label)}`,
  }));
  const visOptions = VIS.map(([v, icon, title, text]) => ({
    value: v,
    label: title,
    icon,
    title: `${title}: ${text}${v === litVis ? '' : switchNote(title)}`,
  }));
  // As in production: Record and its status at the right end of the workspace bar.
  const bar = (
    <div
      className={`recording-controls${isRecording ? ' is-recording' : ''}${slot ? ' in-bar' : ''}`}
    >
      <button
        type="button"
        className={`record-toggle${isRecording ? ' recording' : ''}`}
        title={isRecording ? 'Stop recording (R)' : 'Start recording (R)'}
        onClick={toggle}
      >
        <span className="dot" />
        {isRecording ? 'Stop' : 'Record'}
      </button>
      {!isRecording && armed && (
        <span
          className="recording-status"
          title="Auto-record is on (Settings > Recording Settings). It records from the first pangti of a diwan until after the last."
        >
          <i className="fa fa-refresh" /> Auto-record on · starts with the first pangti
        </span>
      )}
      {!isRecording && uploadNote && <span className="recording-status">{uploadNote}</span>}
      {isRecording && (
        // What is recorded and Private/Public are in the dropdowns below; the rest as before.
        <span className="recording-status">
          <b>{startedAt ? fmt(Math.max(0, now - startedAt) / 1000) : '0:00'}</b>
          {alwaysOn && (
            <>
              {' · '}
              <span title="Starts by itself whenever STTM opens.">Auto-record</span>
            </>
          )}
          {uploadNote && <> · {uploadNote}</>}
          {' · '}
          <LevelMeter level={recLevel.level} heard={recLevel.heard} compact />
          {recLevel.heard === false && (
            <span className="mic-silent-warn">
              <i className="fa fa-exclamation-triangle" /> No sound. Check the mic
            </span>
          )}
        </span>
      )}
    </div>
  );

  // New: what is recorded, Private or Public, and the settings button, in a small row of their own
  // under the workspace bar (the bar itself stays as it was).
  const options = (
    <div className="recording-options">
      {!soundNote && (
        <span className="rec-hint">
          <i className="fa fa-info-circle" /> Please start/stop and change type for each shabad
        </span>
      )}
      {soundNote && soundNote.kind === 'checking' && (
        <span className="rec-sound-note checking">
          <i className="fa fa-circle-o-notch fa-spin" /> Checking the sound…
        </span>
      )}
      {soundNote && soundNote.kind === 'silent' && (
        <span className="rec-sound-note silent" title={`No sound from ${soundNote.label}`}>
          <i className="fa fa-exclamation-triangle" /> No sound from {soundNote.label}. Press Record
          again to record anyway, or <i className="fa fa-cog" /> to pick another input.
        </span>
      )}
      <BarDropdown
        name="kind"
        options={kindOptions}
        value={litKind}
        placeholder="Type"
        question="What are you recording?"
        locked={isRecording}
        onPick={pickKind}
        onCancel={() => {
          pendingStartRef.current = false;
        }}
        open={openMenu}
        setOpen={setOpenMenu}
      />
      <BarDropdown
        name="vis"
        options={visOptions}
        value={litVis}
        placeholder="Private / Public"
        question="Is this diwan online anywhere?"
        locked={isRecording}
        onPick={pickVis}
        onCancel={() => {
          pendingStartRef.current = false;
        }}
        open={openMenu}
        setOpen={setOpenMenu}
      />
      <button
        type="button"
        className="recording-settings"
        title="Recording settings: what is recorded, Private or Public, and the input"
        aria-label="Recording settings"
        onClick={openSettings}
      >
        <i className="fa fa-cog" />
      </button>
    </div>
  );

  return (
    <>
      {slot ? createPortal(bar, slot) : bar}
      {!minimizedBySingleDisplay && options}
      {askVis && (
        <div
          className={`recording-consent-backdrop${mode === 'auto' ? ' over-settings' : ''}`}
          role="dialog"
          aria-modal="true"
        >
          <div className="recording-consent recording-vis">
            <>
              {mode === 'auto' && (
                <p className="auto-intro">
                  <b>Auto-record setup.</b> Answer once. Recording then starts by itself with the
                  first pangti of each diwan and ends after the last. These answers go with every
                  recording.
                </p>
              )}
              <h3>
                {mode === 'auto' ? 'What is usually recorded here?' : 'What are you recording?'}
              </h3>
              <div className="vis-kinds">
                {(mode === 'auto' ? [...KINDS, VARIES] : KINDS).map(([v, label, icon, eg]) => (
                  <button
                    key={v}
                    type="button"
                    className={`vis-option kind${kindChoice === v ? ' on' : ''}`}
                    onClick={() => setKindChoice(v)}
                  >
                    <i
                      className={`fa ${kindChoice === v ? 'fa-check-circle' : 'fa-circle-thin'} tick`}
                    />
                    <i className={`fa ${icon} kind-icon`} />
                    <b>{label}</b>
                    <small>{eg}</small>
                  </button>
                ))}
              </div>
              <h3>
                {mode === 'auto'
                  ? 'Are the diwans here online anywhere?'
                  : 'Is this diwan online anywhere?'}
              </h3>
              {VIS.map(([v, icon, title, text]) => (
                <button
                  key={v}
                  type="button"
                  className={`vis-option ${v}${choice === v ? ' on' : ''}`}
                  onClick={() => setChoice(v)}
                >
                  <i className={`fa ${choice === v ? 'fa-check-circle' : 'fa-circle-thin'} tick`} />
                  <i className={`fa ${icon}`} />
                  <span>
                    <b>{title}</b>
                    <small>{text}</small>
                  </span>
                </button>
              ))}
              {inputs.length > 0 && (
                <label className="mic-device" htmlFor="recording-mic-device">
                  <span>Recording from</span>
                  <select
                    id="recording-mic-device"
                    className="disable-kb-shortcuts"
                    value={inputs.some((d) => d.id === device) ? device : inputs[0].id}
                    onChange={(e) => {
                      setDevice(e.target.value);
                      setSilentOk(false);
                    }}
                  >
                    {(() => {
                      const opt = (d) => (
                        <option key={d.id} value={d.id}>
                          {d.label}
                        </option>
                      );
                      const mixers = inputs.filter((d) => micKind(d.label) === 'mixer');
                      if (!mixers.length) return inputs.map(opt);
                      return [
                        <optgroup key="mixer" label="Mixer">
                          {mixers.map(opt)}
                        </optgroup>,
                        <optgroup key="other" label="Other inputs">
                          {inputs.filter((d) => micKind(d.label) !== 'mixer').map(opt)}
                        </optgroup>,
                      ];
                    })()}
                  </select>
                </label>
              )}
              {inputs.length > 0 &&
                (() => {
                  // Under the input: how it sounds, then one note. Silence comes first (a mic that
                  // hears nothing records nothing); otherwise the mixer is thanked, a laptop mic is
                  // welcomed (with a nudge to the mixer when one can be connected), and an input
                  // picked by accident (webcam, phone, Bluetooth, virtual) is pointed out.
                  // Start is never blocked.
                  const kindNow = micKind((inputs.find((d) => d.id === cardDevice) || {}).label);
                  const { heard } = cardLevel;
                  let tip = null;
                  if (heard === false) {
                    tip = (
                      <span className={`mic-note ${silentOk ? 'warn' : 'quiet'}`}>
                        <i className="fa fa-exclamation-circle" />{' '}
                        {silentOk
                          ? 'Press again to record anyway.'
                          : 'Is it on? Or pick another input.'}
                      </span>
                    );
                  } else if (kindNow === 'mixer') {
                    tip = (
                      <span className="mic-note good">
                        <i className="fa fa-check-circle" /> Mixer connected. Thank you!
                      </span>
                    );
                  } else {
                    tip = (
                      <span className={`mic-note${WRONG_KINDS.includes(kindNow) ? ' warn' : ''}`}>
                        <i className="fa fa-info-circle" />{' '}
                        {WRONG_KINDS.includes(kindNow)
                          ? `${MIC_WARN[kindNow]} The laptop mic or the mixer works better.`
                          : 'This works. A mixer is even better.'}
                      </span>
                    );
                  }
                  return (
                    <div className="mic-status">
                      <LevelMeter level={cardLevel.level} heard={heard} compact />
                      <span
                        className={`mic-heard${heard === true ? ' on' : ''}${heard === false ? ' off' : ''}`}
                      >
                        {HEARD_TEXT[String(heard)]}
                      </span>
                      {tip}
                    </div>
                  );
                })()}
              <div className="recording-consent-actions">
                <button type="button" className="secondary" onClick={closeCard}>
                  Cancel
                </button>
                <button
                  type="button"
                  className="primary"
                  disabled={!choice || !kindChoice}
                  onClick={() => {
                    // A silent input: say so once; a second press records anyway. (Saving from
                    // the settings button with nothing recording records nothing: no need.)
                    if (cardLevel.heard === false && !silentOk && !onlySaves) {
                      setSilentOk(true);
                      return;
                    }
                    startWith(kindChoice, choice);
                  }}
                >
                  {(() => {
                    if (cardLevel.heard === false && silentOk && !onlySaves) return 'Record anyway';
                    if (mode === 'auto') return 'Turn on auto-record';
                    // From the settings button while recording: saves and carries on recording.
                    return isRecording || cardForSettings ? 'Save' : 'Start recording';
                  })()}
                </button>
              </div>
            </>
          </div>
        </div>
      )}
      {welcome && (
        <div
          className={`recording-consent-backdrop${startAfter === 'auto' ? ' over-settings' : ''}`}
          role="dialog"
          aria-modal="true"
        >
          <div className="recording-consent">
            <h3>May we record, with your permission?</h3>
            <p className="recording-ask">
              You are doing the seva here, so we ask you. With your OK we save:
            </p>
            <ul className="recording-points">
              <li>
                <i className="fa fa-microphone" />
                The audio from when you press Record until Stop
              </li>
              <li>
                <i className="fa fa-list-ul" />
                The pangtis you show, and when
              </li>
              <li>
                <i className="fa fa-lock" />
                <span>
                  Mark it <b>Private</b> when this diwan is not livestreamed or posted anywhere (not
                  on YouTube, Instagram, Facebook...). Private is the most valuable, and never
                  trained on.
                </span>
              </li>
              <li>
                <i className="fa fa-heart" />
                Every recording makes Gurbani recognition better
              </li>
            </ul>
            <label className="recording-consent-field" htmlFor="recording-gurdwara">
              <input
                id="recording-gurdwara"
                className="disable-kb-shortcuts"
                value={gurdwara}
                placeholder="Gurdwara Sahib name (required)"
                onChange={(e) => setGurdwara(e.target.value)}
              />
            </label>
            <div className="recording-consent-actions">
              <button
                type="button"
                className="secondary"
                onClick={() => {
                  setWelcome(false);
                  if (startAfter === 'auto') tellSettings();
                  setStartAfter(false);
                }}
              >
                Not now
              </button>
              <button
                type="button"
                className="primary"
                disabled={!gurdwara.trim()}
                title={gurdwara.trim() ? '' : 'Type the Gurdwara Sahib name first'}
                onClick={agree}
              >
                {startAfter ? 'Yes, record' : 'Yes, I agree'}
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  );
};

RecordingControls.propTypes = {
  refreshKey: PropTypes.string,
  searchRef: PropTypes.shape({ current: PropTypes.any }),
};

export default RecordingControls;
