// Shown once, the first time Voice Autopilot is open for this sevadaar: what it is good at, and
// that a sevadaar should keep watching the screen. It fades in; "I understand" fades it out and
// Autopilot comes up. Kept short on purpose.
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
  { icon: 'fa-check-circle', text: 'WELCOME_GOOD', tone: 'is-good' },
  { icon: 'fa-eye', text: 'WELCOME_WATCH', tone: 'is-care' },
  { icon: 'fa-hand-pointer-o', text: 'WELCOME_CONTROL', tone: 'is-good' },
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
    <div className="vf-autopilot is-idle">
      <div className={`vf-ap-start is-denied vf-ap-card vf-welcome${leaving ? ' is-leaving' : ''}`}>
        <div className="vf-ap-badge">
          <AudioCaptureIcon size={26} />
        </div>
        <div className="vf-ap-start-text">
          <div className="vf-ap-start-title">{t('WELCOME_TITLE')}</div>
          <div className="vf-ap-start-desc">{t('WELCOME_LEAD')}</div>
        </div>
        <ul className="vf-welcome-points">
          {POINTS.map(({ icon, text, tone }) => (
            <li key={text} className={tone}>
              <i className={`fa ${icon}`} aria-hidden="true" />
              <span>{t(text)}</span>
            </li>
          ))}
        </ul>
        <div className="vf-ap-actions">
          <button type="button" className="vf2-switch is-primary" onClick={understood} autoFocus>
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
