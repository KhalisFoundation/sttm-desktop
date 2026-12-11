import React, { useEffect, useState } from 'react';
import { ipcRenderer } from 'electron';

import { Switch } from '../../common/sttm-ui';

const remote = require('@electron/remote');

const { i18n } = remote.require('./app');

const AUTO_KINDS = {
  kirtan: 'Kirtan',
  raag_darbar: 'Raag Darbar Kirtan',
  akhand_kirtan: 'Sangat Kirtan',
  paath: 'Paath',
  sangat_paath: 'Sangat Paath',
  sung_bani: 'Sung Paath',
  other: 'It varies',
};

const RecordingSettings = () => {
  const [gurdwaraName, setGurdwaraName] = useState('');
  // Auto-record every diwan: for a Gurdwara Sahib that uses STTM regularly. Set up once; recording
  // then starts by itself whenever STTM opens. null = off, else the saved setup.
  const [auto, setAuto] = useState(null);
  const [asking, setAsking] = useState(false); // the setup card is open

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
        <p className="recording-note">
          {auto
            ? `On: ${AUTO_KINDS[auto.kind] || 'Recording'}, ${
                auto.visibility === 'public' ? 'Public' : 'Private'
              }. Each diwan is recorded from its first pangti until after its last, with nobody pressing Record or Stop. Switch off and on again to change the setup.`
            : 'For a Gurdwara Sahib that uses STTM regularly. Set up once; after that every diwan is recorded by itself, from its first pangti until after its last, and uploads as it goes. Nobody presses Record or Stop.'}
        </p>
      </div>
    </div>
  );
};

export default RecordingSettings;
