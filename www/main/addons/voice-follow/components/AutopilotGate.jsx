// The Autopilot tab where Autopilot is not open yet (rules: ../access.js): sign in once, or join the
// waitlist.
import React from 'react';
import PropTypes from 'prop-types';
import { useStoreActions, useStoreState } from 'easy-peasy';
import { i18n } from '../../../common/i18n';

const { shell } = require('electron');

const t = (key) => i18n.t(`VOICE_FOLLOW.${key}`);

const AutopilotGate = ({ access }) => {
  const { autopilotWaitlistUrl } = useStoreState((state) => state.app);
  const { setOverlayScreen } = useStoreActions((actions) => actions.app);
  const waitlist = access === 'waitlist';
  const name = waitlist ? 'WAITLIST' : 'SIGN_IN';
  const noPage = waitlist && !autopilotWaitlistUrl;
  const onClick = () =>
    waitlist ? shell.openExternal(autopilotWaitlistUrl) : setOverlayScreen('auth-dialog');

  return (
    <div className="vf-autopilot is-idle">
      <div className="vf-ap-start is-denied">
        <div className="vf-ap-start-text">
          <div className="vf-ap-start-title">{t(`${name}_TITLE`)}</div>
          <div className="vf-ap-start-desc">{t(noPage ? 'WAITLIST_SOON' : `${name}_DESC`)}</div>
        </div>
        {!noPage && (
          <div className="vf-ap-actions">
            <button type="button" className="vf2-switch is-primary" onClick={onClick}>
              {t(`${name}_BUTTON`)}
            </button>
          </div>
        )}
      </div>
    </div>
  );
};

AutopilotGate.propTypes = {
  access: PropTypes.oneOf(['signIn', 'waitlist']).isRequired,
};

export default AutopilotGate;
