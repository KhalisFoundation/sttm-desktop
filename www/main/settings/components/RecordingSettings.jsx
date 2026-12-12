import React, { useEffect, useState } from 'react';
import { ipcRenderer } from 'electron';

import { Switch } from '../../common/sttm-ui';
import { micKind } from '../../common/mic-check';

const remote = require('@electron/remote');

const { i18n } = remote.require('./app');

const DEVICE_KEY = 'sttm-data-mic-device'; // the input chosen on this PC (the recorder reads it)

// The computer's audio inputs, mixers first.
const listInputs = async () => {
  try {
    const devices = await navigator.mediaDevices.enumerateDevices();
    return devices
      .filter((d) => d.kind === 'audioinput' && d.deviceId !== 'communications')
      .map((d) => ({
        id: d.deviceId,
        label: (d.label || 'Microphone').replace(/^Default - (.*)$/, 'System default ($1)'),
      }))
      .sort((a, b) => (micKind(b.label) === 'mixer') - (micKind(a.label) === 'mixer'));
  } catch (_) {
    return [];
  }
};

const RecordingSettings = () => {
  const [gurdwaraName, setGurdwaraName] = useState('');
  // Auto-record every diwan: for a Gurdwara Sahib that uses STTM regularly. Set up once; recording
  // then starts by itself whenever STTM opens. null = off, else the saved setup.
  const [auto, setAuto] = useState(null);
  const [asking, setAsking] = useState(false); // being switched on
  const [inputs, setInputs] = useState([]);
  const [device, setDevice] = useState('default');

  const save = (next) => {
    ipcRenderer.invoke('save-recording-settings', next);
  };

  useEffect(() => {
    ipcRenderer.invoke('get-recording-settings').then((prefs) => {
      setGurdwaraName(prefs.gurdwaraName || '');
      setAuto(prefs.always || null);
    });
    // The setup card (RecordingControls) finished or was cancelled.
    const refresh = () =>
      ipcRenderer.invoke('get-recording-settings').then((prefs) => {
        setAuto(prefs.always || null);
        setAsking(false);
      });
    window.addEventListener('sttm-data-auto-changed', refresh);
    listInputs().then((list) => {
      setInputs(list);
      let saved = null;
      try {
        saved = window.localStorage.getItem(DEVICE_KEY);
      } catch (_) {
        /* the first input */
      }
      const pick = list.find((d) => d.id === saved) || list[0];
      if (pick) setDevice(pick.id);
    });
    return () => window.removeEventListener('sttm-data-auto-changed', refresh);
  }, []);

  const toggleAuto = (on) => {
    if (on) {
      setAsking(true);
      window.dispatchEvent(new Event('sttm-data-auto-setup'));
    } else {
      ipcRenderer.invoke('set-recording-always-off').then((prefs) => setAuto(prefs.always || null));
    }
  };

  const pickDevice = (id) => {
    setDevice(id);
    try {
      window.localStorage.setItem(DEVICE_KEY, id);
    } catch (_) {
      /* not remembered */
    }
    // Auto-record is waiting on the old input: switch it over to this one.
    if (auto) {
      ipcRenderer.invoke('set-recording-always-off').then(() => {
        setAsking(true);
        window.dispatchEvent(new Event('sttm-data-auto-setup'));
      });
    }
  };

  return (
    <div className="settings-container" id="recording-settings">
      <div className="controls-container">
        <h4>{i18n.t('SETTINGS.RECORDING_SETTINGS')}</h4>
        <div className="control-item">
          <span>Gurdwara name</span>
          <input
            className="disable-kb-shortcuts recording-field"
            value={gurdwaraName}
            onChange={(e) => {
              const { value } = e.target;
              setGurdwaraName(value);
              save({ gurdwaraName: value });
            }}
          />
        </div>
        <div className="control-item">
          <span>Auto-record every diwan</span>
          <Switch
            controlId="auto-record-switch"
            className="control-item-switch-auto-record"
            value={Boolean(auto) || asking}
            onToggle={toggleAuto}
          />
        </div>
        {inputs.length > 0 && (
          <div className="control-item">
            <span>Record from</span>
            <select
              className="disable-kb-shortcuts recording-field"
              value={device}
              onChange={(e) => pickDevice(e.target.value)}
            >
              {inputs.map((d) => (
                <option key={d.id} value={d.id}>
                  {d.label}
                </option>
              ))}
            </select>
          </div>
        )}
        <p className="recording-note">
          {auto
            ? 'On. Each diwan is recorded from its first pangti until after its last, and uploads as it goes. Nobody presses Record or Stop. Recordings are filed as Private.'
            : 'For a Gurdwara Sahib that uses STTM regularly. Switch on once; after that every diwan is recorded by itself, from its first pangti until after its last, and uploads as it goes. Nobody presses Record or Stop.'}
        </p>
      </div>
    </div>
  );
};

export default RecordingSettings;
