// "Still following along?" over the pangti being followed, after a long time without anybody using the
// computer (presence.js), and what to do after "Fix it".
import React from 'react';
import PropTypes from 'prop-types';
import { i18n } from '../../../common/i18n';

const t = (key) => i18n.t(`VOICE_FOLLOW.PRESENCE.${key}`);

const PresenceCheck = ({ state, onYes, onFix, onSearch, onClose }) => {
  const isFixing = state === 'fix';
  const look = state === 'urgent' ? 'is-unanswered is-urgent' : `is-${state}`;
  return (
    <section className={`vf-presence ${look}`} role="status" aria-live="polite">
      <div className="vf-presence-text">
        <b>{t(isFixing ? 'FIX_TITLE' : 'TITLE')}</b>
        <span>{t(isFixing ? 'FIX_HOW' : 'QUESTION')}</span>
      </div>
      <div className="vf-presence-actions">
        <button type="button" className="vf2-switch" onClick={isFixing ? onClose : onFix}>
          {t(isFixing ? 'CLOSE' : 'FIX')}
        </button>
        <button
          type="button"
          className="vf2-switch is-primary"
          onClick={isFixing ? onSearch : onYes}
        >
          {t(isFixing ? 'SEARCH' : 'YES')}
        </button>
      </div>
    </section>
  );
};
PresenceCheck.propTypes = {
  state: PropTypes.oneOf(['ask', 'unanswered', 'urgent', 'fix']).isRequired,
  onYes: PropTypes.func.isRequired,
  onFix: PropTypes.func.isRequired,
  onSearch: PropTypes.func.isRequired,
  onClose: PropTypes.func.isRequired,
};

export default PresenceCheck;
