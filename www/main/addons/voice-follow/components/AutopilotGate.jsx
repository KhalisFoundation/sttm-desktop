// The Autopilot tab where Autopilot is not open yet (rules: ../access.js): sign in once, join the
// waitlist, say who you are (../accessRequest.js), or wait for our approval.
import React, { useState } from 'react';
import PropTypes from 'prop-types';
import { useStoreActions, useStoreState } from 'easy-peasy';
import { i18n } from '../../../common/i18n';
import { startsAfterDetails } from '../access';
import DetailsForm from './DetailsForm';
import { checkAutopilotRequest } from '../../../gradual-releases/autopilot';

const { shell } = require('electron');

const t = (key) => i18n.t(`VOICE_FOLLOW.${key}`);

const AutopilotGate = ({ access }) => {
  const { autopilotWaitlistUrl, autopilotLevel, autopilotRequest } = useStoreState(
    (state) => state.app,
  );
  const { setOverlayScreen, setAutopilotStartAsked } = useStoreActions((actions) => actions.app);
  const [isEditing, setIsEditing] = useState(false);
  const editing = access === 'pending' && isEditing;
  let submit = autopilotLevel === 'approval' ? 'DETAILS_BUTTON_APPROVAL' : 'DETAILS_BUTTON';
  if (editing) submit = 'DETAILS_SAVE';

  if (access === 'details' || editing) {
    return (
      <div className="vf-autopilot is-idle is-details">
        <div className="vf-ap-start vf-ap-details">
          <div className="vf-ap-start-text">
            <div className="vf-ap-start-title">
              {t(editing ? 'DETAILS_EDIT_TITLE' : 'DETAILS_TITLE')}
            </div>
            <div className="vf-ap-start-desc">{t('DETAILS_DESC')}</div>
          </div>
          <DetailsForm
            key={editing ? 'edit' : 'first'}
            button={submit}
            onCancel={editing ? () => setIsEditing(false) : undefined}
            onSaved={() => {
              setIsEditing(false);
              if (!editing) setAutopilotStartAsked(startsAfterDetails(autopilotLevel));
            }}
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
            {pending && (
              <button type="button" className="vf2-switch" onClick={() => setIsEditing(true)}>
                {t('DETAILS_EDIT')}
              </button>
            )}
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
