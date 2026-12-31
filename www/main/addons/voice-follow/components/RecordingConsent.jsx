// Asked each time the sevadaar turns on Settings > Other Options > "Record audio to improve
// Khalis Autopilot": why, what is recorded, where it is kept and how to turn it off. Nothing is
// recorded until they agree (VoiceFollow.jsx records only with the setting on AND agreed);
// "Not now" turns the setting back off. Turning the setting off forgets the agreement, so
// turning it on again asks again.
import React, { useEffect } from 'react';
import { useStoreActions, useStoreState } from 'easy-peasy';
import { i18n } from '../../../common/i18n';

const t = (key) => i18n.t(`VOICE_FOLLOW.${key}`);
const AGREED_KEY = 'vfRecordingAgreed'; // read at start by common/store/GlobalState.js

const saveAgreed = (agreed) => {
  try {
    if (agreed) window.localStorage.setItem(AGREED_KEY, '1');
    else window.localStorage.removeItem(AGREED_KEY);
  } catch (_) {
    // private storage: it simply asks again next launch
  }
};

const POINTS = [
  { icon: 'fa-heart', name: 'WHY' },
  { icon: 'fa-microphone', name: 'WHAT' },
  { icon: 'fa-laptop', name: 'WHERE' },
  { icon: 'fa-power-off', name: 'OFF' },
];

const RecordingConsent = () => {
  const wanted = useStoreState((state) => state.userSettings.autopilotRecording) === true;
  const agreed = useStoreState((state) => state.app.autopilotRecordingAgreed);
  const { setAutopilotRecordingAgreed } = useStoreActions((actions) => actions.app);
  const { setAutopilotRecording } = useStoreActions((actions) => actions.userSettings);

  // The setting went off (here, in Settings or from the Recording sign): forget the agreement.
  useEffect(() => {
    if (wanted || !agreed) return;
    saveAgreed(false);
    setAutopilotRecordingAgreed(false);
  }, [wanted, agreed, setAutopilotRecordingAgreed]);

  if (!wanted || agreed) return null;

  const agree = () => {
    saveAgreed(true);
    setAutopilotRecordingAgreed(true);
  };
  const decline = () => setAutopilotRecording(false);

  return (
    <div className="vf-autopilot vf-consent" role="dialog" aria-modal="true">
      <div className="vf-consent-card">
        <div className="vf-consent-title">{t('CONSENT_TITLE')}</div>
        <div className="vf-consent-lead">{t('CONSENT_LEAD')}</div>
        <ul className="vf-consent-points">
          {POINTS.map(({ icon, name }) => (
            <li key={name}>
              <i className={`fa ${icon}`} aria-hidden="true" />
              <span>
                <b>{t(`CONSENT_${name}_TITLE`)}</b> {t(`CONSENT_${name}`)}
              </span>
            </li>
          ))}
        </ul>
        <div className="vf-consent-actions">
          <button type="button" className="vf-consent-no" onClick={decline}>
            {t('CONSENT_NO')}
          </button>
          <button type="button" className="vf-consent-yes" onClick={agree}>
            {t('CONSENT_YES')}
          </button>
        </div>
      </div>
    </div>
  );
};

export default RecordingConsent;
