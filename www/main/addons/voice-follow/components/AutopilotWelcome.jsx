// Shown once, the first time a sevadaar opens the Khalis Autopilot tab: what it is good at, and that a
// sevadaar should keep watching the screen. It fills the pane and fades in; "I understand" fades it out,
// and the details form (asked once) or Autopilot comes up. Kept short on purpose.
import React, { useState } from 'react';
import PropTypes from 'prop-types';
import { i18n } from '../../../common/i18n';
import AudioCaptureIcon from './AudioCaptureIcon';

const t = (key) => i18n.t(`VOICE_FOLLOW.${key}`);
const WELCOMED_KEY = 'vfWelcomed';
const FADE_MS = 280; // matches .vf-welcome.is-leaving in _voice-follow.scss

export const readWelcomed = () => {
  try {
    return window.localStorage.getItem(WELCOMED_KEY) === '1';
  } catch (_) {
    return false;
  }
};

const POINTS = [
  { icon: 'fa-check', name: 'GOOD', tone: 'is-good' },
  { icon: 'fa-eye', name: 'WATCH', tone: 'is-care' },
  { icon: 'fa-hand-pointer-o', name: 'CONTROL', tone: 'is-good' },
];

const AutopilotWelcome = ({ onDone }) => {
  const [leaving, setLeaving] = useState(false);
  const understood = () => {
    if (leaving) return;
    try {
      window.localStorage.setItem(WELCOMED_KEY, '1');
    } catch (_) {
      // private storage: the welcome simply shows again next launch
    }
    setLeaving(true);
    setTimeout(onDone, FADE_MS);
  };

  return (
    <div className="vf-autopilot vf-welcome-screen">
      <div className={`vf-welcome${leaving ? ' is-leaving' : ''}`}>
        <div className="vf-welcome-body">
          <div className="vf-welcome-mark">
            <AudioCaptureIcon size={34} />
          </div>
          <div className="vf-welcome-title">
            {t('WELCOME_TITLE')}
            <span className="vf-welcome-beta">{t('WELCOME_BETA')}</span>
          </div>
          <div className="vf-welcome-lead">{t('WELCOME_LEAD')}</div>
          <ul className="vf-welcome-points">
            {POINTS.map(({ icon, name, tone }) => (
              <li key={name} className={tone}>
                <span className="vf-welcome-icon">
                  <i className={`fa ${icon}`} aria-hidden="true" />
                </span>
                <span className="vf-welcome-point">
                  <b>{t(`WELCOME_${name}_TITLE`)}</b>
                  <span>{t(`WELCOME_${name}`)}</span>
                </span>
              </li>
            ))}
          </ul>
          <button type="button" className="vf-welcome-button" onClick={understood} autoFocus>
            {t('WELCOME_BUTTON')}
          </button>
        </div>
      </div>
    </div>
  );
};

AutopilotWelcome.propTypes = {
  onDone: PropTypes.func.isRequired,
};

export default AutopilotWelcome;
