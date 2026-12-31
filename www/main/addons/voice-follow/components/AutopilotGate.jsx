// The Autopilot tab where Autopilot is not open yet (rules: ../access.js): sign in once, join the
// waitlist, say who you are (../accessRequest.js), or wait for our approval.
import React, { useState } from 'react';
import PropTypes from 'prop-types';
import { useStoreActions, useStoreState } from 'easy-peasy';
import { i18n } from '../../../common/i18n';
import { startsAfterDetails } from '../access';
import { checkDetails } from '../accessRequest';
import AudioCaptureIcon from './AudioCaptureIcon';
import { saveAutopilotRequest, checkAutopilotRequest } from '../../../gradual-releases/autopilot';

const { shell } = require('electron');

const t = (key) => i18n.t(`VOICE_FOLLOW.${key}`);

const FIELDS = [
  {
    name: 'gurdwara',
    icon: 'fa-map-marker',
    label: 'DETAILS_GURDWARA',
    hint: 'DETAILS_GURDWARA_HINT',
  },
  { name: 'sevadaar', icon: 'fa-user', label: 'DETAILS_SEVADAAR' },
  {
    name: 'contact',
    icon: 'fa-phone',
    label: 'DETAILS_CONTACT',
    note: 'DETAILS_CONTACT_NOTE',
    hint: 'DETAILS_CONTACT_HINT',
  },
];

// The first time: Gurdwara Sahib, sevadaar, and a phone number or email.
const DetailsForm = ({ approval, onSaved }) => {
  const [given, setGiven] = useState({ gurdwara: '', sevadaar: '', contact: '' });
  const [wrong, setWrong] = useState([]);
  const onSubmit = (event) => {
    event.preventDefault();
    const checked = checkDetails(given);
    setWrong(checked.wrong);
    if (checked.wrong.length) return;
    saveAutopilotRequest(checked.details);
    onSaved();
  };

  return (
    <form className="vf-ap-form" onSubmit={onSubmit} noValidate>
      {FIELDS.map(({ name, icon, label, note, hint }, index) => {
        const isWrong = wrong.includes(name);
        return (
          <label key={name} className={`vf-ap-field${isWrong ? ' is-wrong' : ''}`}>
            <span className="vf-ap-field-label">
              <span>
                {t(label)}
                {note && !isWrong && <span className="vf-ap-field-note"> ({t(note)})</span>}
              </span>
              {isWrong && (
                <span className="vf-ap-field-error">{t(`DETAILS_NEED_${name.toUpperCase()}`)}</span>
              )}
            </span>
            <span className="vf-ap-field-box">
              <i className={`fa ${icon}`} aria-hidden="true" />
              <input
                type="text"
                autoFocus={index === 0}
                value={given[name]}
                placeholder={hint ? t(hint) : ''}
                aria-invalid={isWrong}
                onChange={(event) => setGiven({ ...given, [name]: event.target.value })}
              />
            </span>
          </label>
        );
      })}
      <button type="submit" className="vf2-switch is-primary">
        {t(approval ? 'DETAILS_BUTTON_APPROVAL' : 'DETAILS_BUTTON')}
      </button>
      <div className="vf-ap-form-note">{t('DETAILS_PRIVACY')}</div>
    </form>
  );
};

DetailsForm.propTypes = {
  approval: PropTypes.bool.isRequired,
  onSaved: PropTypes.func.isRequired,
};

const AutopilotGate = ({ access }) => {
  const { autopilotWaitlistUrl, autopilotLevel, autopilotRequest } = useStoreState(
    (state) => state.app,
  );
  const { setOverlayScreen, setAutopilotStartAsked } = useStoreActions((actions) => actions.app);

  if (access === 'details') {
    return (
      <div className="vf-autopilot is-idle">
        <div className="vf-ap-start is-denied vf-ap-card">
          <div className="vf-ap-badge">
            <AudioCaptureIcon size={26} />
          </div>
          <div className="vf-ap-start-text">
            <div className="vf-ap-start-title">{t('DETAILS_TITLE')}</div>
            <div className="vf-ap-start-desc">{t('DETAILS_DESC')}</div>
          </div>
          <DetailsForm
            approval={autopilotLevel === 'approval'}
            onSaved={() => setAutopilotStartAsked(startsAfterDetails(autopilotLevel))}
          />
        </div>
      </div>
    );
  }

  const waitlist = access === 'waitlist';
  const pending = access === 'pending';
  let name = waitlist ? 'WAITLIST' : 'SIGN_IN';
  if (pending) name = autopilotRequest.sent ? 'PENDING' : 'PENDING_SAVED';
  const noPage = waitlist && !autopilotWaitlistUrl;
  const onClick = () => {
    if (pending) checkAutopilotRequest();
    else if (waitlist) shell.openExternal(autopilotWaitlistUrl);
    else setOverlayScreen('auth-dialog');
  };

  return (
    <div className="vf-autopilot is-idle">
      <div className="vf-ap-start is-denied vf-ap-card">
        {pending && (
          <div className="vf-ap-badge">
            <i className="fa fa-clock-o" aria-hidden="true" />
          </div>
        )}
        <div className="vf-ap-start-text">
          <div className="vf-ap-start-title">{t(`${name}_TITLE`)}</div>
          <div className="vf-ap-start-desc">{t(noPage ? 'WAITLIST_SOON' : `${name}_DESC`)}</div>
        </div>
        {!noPage && (
          <div className="vf-ap-actions">
            <button type="button" className="vf2-switch is-primary" onClick={onClick}>
              {t(pending ? 'PENDING_BUTTON' : `${name}_BUTTON`)}
            </button>
          </div>
        )}
      </div>
    </div>
  );
};

AutopilotGate.propTypes = {
  access: PropTypes.oneOf(['signIn', 'waitlist', 'details', 'pending']).isRequired,
};

export default AutopilotGate;
