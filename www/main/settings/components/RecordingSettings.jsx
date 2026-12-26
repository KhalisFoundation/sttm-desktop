import React, { useEffect, useState } from 'react';
import { ipcRenderer } from 'electron';

import { Switch } from '../../common/sttm-ui';
import { useUploadStatus } from '../../common/hooks';

const remote = require('@electron/remote');

const { i18n } = remote.require('./app');

const AUTO_KINDS = {
  kirtan: 'Kirtan',
  raag_darbar: 'Raag Darbar Kirtan',
  akhand_kirtan: 'AKJ Kirtan',
  dodra_kirtan: 'Dodra Kirtan',
  paath: 'Paath',
  sangat_paath: 'Sangat Paath',
  other: 'It varies',
};

// What Settings says about recordings on this computer, from the upload queue's status.
const uploadSummary = (u) => {
  if (!u.uploadsOn) return 'This build does not upload. Recordings are kept in this folder.';
  if (u.sending > 0) return `Uploading now${u.waiting > 1 ? ` (${u.waiting} to go)` : ''}.`;
  if (u.waiting > 0) {
    return `${u.waiting} not uploaded yet (no internet, or the upload failed). Safe in this folder; tried again every few minutes.`;
  }
  if (u.lastOkAt || u.secondWaiting > 0) {
    const at =
      u.lastOkAt &&
      new Date(u.lastOkAt).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
    const backup =
      u.secondWaiting > 0
        ? ` The backup copy of ${u.secondWaiting} is still to be sent; ${
            u.secondWaiting > 1 ? 'they stay' : 'it stays'
          } in this folder until then.`
        : '';
    return `Everything is uploaded.${at ? ` Last upload at ${at}.` : ''}${backup}`;
  }
  return 'Nothing is waiting. Recordings stay in this folder only until they are uploaded.';
};

const RecordingSettings = () => {
  const uploads = useUploadStatus();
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
        <div className="control-item">
          <span>Recordings on this computer</span>
          <button
            type="button"
            className="recording-folder-btn"
            onClick={() => ipcRenderer.invoke('open-recordings-folder')}
          >
            <i className="fa fa-folder-open-o" /> Open folder
          </button>
        </div>
        <p className={`recording-note${uploads.waiting > 0 ? ' waiting' : ''}`}>
          {uploadSummary(uploads)}
        </p>
        {uploads.secondCopy && (
          <p className="recording-note waiting">
            The backup copy of an earlier recording did not go through ({uploads.secondCopy.last}).
            That recording is in the main store and safe; the team is told automatically.
          </p>
        )}
      </div>
    </div>
  );
};

export default RecordingSettings;
