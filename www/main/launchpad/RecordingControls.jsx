import React, { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import PropTypes from 'prop-types';
import { ipcRenderer } from 'electron';
import { useStoreState, useStoreActions } from 'easy-peasy';

import { useKeys, useRecordingState, useUploadStatus } from '../common/hooks';
import { MIC_WARN, micKind, useInputLevel, LevelMeter } from '../common/mic-check';

const HEARD_TEXT = { true: 'Hearing it', null: 'Listening', false: 'No sound' };
// Inputs that are probably the wrong one (kinds from common/mic-check): their note is red.
const WRONG_KINDS = ['webcam', 'phone', 'bluetooth', 'virtual'];

// What is being recorded (the folder under sttm-data/<private|public>/ in Azure).
const KINDS = [
  [
    'kirtan',
    'Kirtan',
    'fa-music',
    'Shabad Kirtan by Ragi Singhs, and Bani sung as Kirtan: Asa Di Vaar, Kirtan Roopi Rehras Sahib',
  ],
  ['raag_darbar', 'Raag Darbar Kirtan', 'fa-volume-up', 'Raag Kirtan, long drawn-out singing'],
  ['akhand_kirtan', 'Sangat Kirtan', 'fa-refresh', 'Sangat sings together: AKJ, Dodra'],
  ['paath', 'Paath', 'fa-book', 'One person reciting: Japji Sahib Ji, Sukhmani Sahib Ji'],
  ['sangat_paath', 'Sangat Paath', 'fa-users', 'Sangat recites together'],
];
const { uploadLine } = require('../data-recording/upload-queue');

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
const kindName = (k) => ([...KINDS, VARIES].find(([v]) => v === k) || [])[1] || '';

const VIS = [
  [
    'private',
    'fa-lock',
    'Private',
    'Not livestreamed or posted anywhere. The most valuable; never trained on.',
  ],
  ['public', 'fa-globe', 'Public', 'Livestreamed or posted (YouTube, Instagram, Facebook...).'],
];

// Settings shows whether Auto-record is on: tell it whenever that may have changed.
const tellSettings = () => window.dispatchEvent(new Event('sttm-data-auto-changed'));

const fmt = (s) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;

// STTM Data recording bar (top right of the workspace): pick what is being recorded,
// Private (not online anywhere: the most valuable, kept for fair testing, never trained on) or
// Public (livestreamed or shared: used for training), then Record / Stop. A short welcome card
// with the consent and the Gurdwara Sahib name (required) shows when the app opens, until given.
const RecordingControls = ({ refreshKey, searchRef }) => {
  // STTM Data build: recording is always on (no Voice Autopilot in this build).
  const { dataRecording } = useStoreState((state) => state.userSettings);
  const { setDataRecording } = useStoreActions((actions) => actions.userSettings);
  useEffect(() => {
    if (dataRecording !== true) setDataRecording(true);
  }, [dataRecording]);
  const enabled = true;
  const isRecording = useRecordingState();
  const uploads = useUploadStatus();
  const [prefs, setPrefs] = useState(null);
  const [kind, setKind] = useState(null);
  const [kindChoice, setKindChoice] = useState(null);
  const [visibility, setVisibility] = useState(null); // asked for every recording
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
  // The right end of the workspace bar (next to the Voice Autopilot mic chip), when it is there.
  const [slot, setSlot] = useState(null);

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

  useEffect(() => {
    if (prefs) setSlot(document.querySelector('.workspace-bar-right'));
  }, [prefs]);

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
    ipcRenderer.on('recording-toggle', onToggle);
    ipcRenderer.on('recording-arm', onArm);
    return () => {
      ipcRenderer.removeListener('recording-toggle', onToggle);
      ipcRenderer.removeListener('recording-arm', onArm);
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

  // Each recording: ask whether this diwan is online anywhere, then start.
  const askThenStart = (nextMode = 'once') => {
    setMode(nextMode);
    setChoice(null);
    setKindChoice(null);
    setSilentOk(false);
    const saved = savedDevice();
    setDevice(saved || 'default');
    listInputs().then((list) => {
      setInputs(list);
      // Nothing chosen on this PC yet: start on the mixer when there is one.
      const mixer = list.find((d) => micKind(d.label) === 'mixer');
      if (!saved && mixer) setDevice(mixer.id);
    });
    setAskVis(true);
  };

  const startWith = (k, vis) => {
    setKind(k);
    setVisibility(vis);
    setAskVis(false);
    try {
      window.localStorage.setItem(DEVICE_KEY, device);
    } catch (_) {
      /* not remembered: asked again next time */
    }
    const chosen = inputs.find((d) => d.id === device) || inputs[0];
    const label = chosen ? chosen.label : '';
    setRecDevice(chosen ? chosen.id : 'default');
    ipcRenderer.send('toggle-recording', {
      kind: k,
      visibility: vis,
      mic: micKind(label), // inferred from the input's name
      micLabel: label,
      always: mode === 'auto',
    });
    if (mode === 'auto') {
      autoStartedRef.current = true; // it is running now; nothing more to start this launch
      ipcRenderer.invoke('get-recording-settings').then(setPrefs).then(tellSettings);
    }
  };

  const closeCard = () => {
    setAskVis(false);
    if (mode === 'auto') tellSettings();
  };

  const toggle = () => {
    if (!enabled || !prefs) return;
    if (isRecording) {
      ipcRenderer.send('toggle-recording', {});
      return;
    }
    if (!prefs.consentGiven || !prefs.gurdwaraName) {
      setStartAfter('once');
      setWelcome(true);
      return;
    }
    askThenStart();
  };

  // Settings > Recording Settings > Auto-record every diwan was switched on: do its setup now.
  const toggleRef = useRef(null);
  toggleRef.current = { prefs, isRecording };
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
      askThenStart('auto');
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

  const handleKey = () => {
    if (searchRef && searchRef.current && document.activeElement === searchRef.current) return;
    toggle();
  };
  useKeys('KeyR', 'single', handleKey);

  if (!enabled || !prefs) return null;
  const kindLabel = kindName(kind);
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
        <span className="recording-status">
          {kindLabel}
          {' · '}
          <i className={visibility === 'private' ? 'fa fa-lock' : 'fa fa-globe'} />{' '}
          {visibility === 'private' ? 'Private' : 'Public'}
          {' · '}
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

  return (
    <>
      {slot ? createPortal(bar, slot) : bar}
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
                    // A silent input: say so once; a second press records anyway.
                    if (cardLevel.heard === false && !silentOk) {
                      setSilentOk(true);
                      return;
                    }
                    startWith(kindChoice, choice);
                  }}
                >
                  {(() => {
                    if (cardLevel.heard === false && silentOk) return 'Record anyway';
                    return mode === 'auto' ? 'Turn on auto-record' : 'Start recording';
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
