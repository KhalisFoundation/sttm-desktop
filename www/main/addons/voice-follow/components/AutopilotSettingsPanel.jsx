// Khalis Autopilot's options while it is not listening: beside the start screen, opened by the gear at its
// top right. Three views: the main ones, the advanced ones (also opened by the computer check's tick),
// and the form to edit the Gurdwara Sahib details.
import React, { useEffect, useRef } from 'react';
import PropTypes from 'prop-types';
import { useStoreState } from 'easy-peasy';
import { i18n } from '../../../common/i18n';
import { savedAutopilotDetails } from '../../../gradual-releases/autopilot';
import DetailsForm from './DetailsForm';
import HwCheck from './HwCheck';
import {
  PaathEarlyPick,
  PauseSlidePick,
  ScrollModeRow,
  SpeechModelPick,
  TranslitPick,
  useAutopilotOptions,
} from './autopilotOptions';

const t = (key) => i18n.t(`VOICE_FOLLOW.MENU.${key}`);

// The title of each view, and the X that closes the settings. It takes the focus as they open.
const SideHead = ({ children, onClose, focusRef }) => (
  <div className="vf-ap-side-head">
    {children}
    <button
      type="button"
      id="vf-settings-close"
      ref={focusRef}
      className="vf-gear"
      title={t('CLOSE')}
      aria-label={t('CLOSE')}
      onClick={onClose}
    >
      <i className="fa fa-times" aria-hidden="true" />
    </button>
  </div>
);
SideHead.propTypes = {
  children: PropTypes.node.isRequired,
  onClose: PropTypes.func.isRequired,
  focusRef: PropTypes.shape({ current: PropTypes.instanceOf(Element) }),
};

const AutopilotSettingsPanel = ({ view, onView }) => {
  const options = useAutopilotOptions();
  // Changes with every save, so the name below is always the saved one.
  const request = useStoreState((state) => state.app.autopilotRequest);
  const toMain = () => onView('main');
  const close = () => onView('');
  const closeRef = useRef(null);
  useEffect(() => {
    if (closeRef.current) closeRef.current.focus();
  }, []);

  if (view === 'details') {
    return (
      <aside className="vf-ap-side" key="details">
        <SideHead onClose={close} focusRef={closeRef}>
          <div className="vf-ap-side-title" role="heading" aria-level={2}>
            {i18n.t('VOICE_FOLLOW.DETAILS_EDIT_TITLE')}
          </div>
        </SideHead>
        <DetailsForm button="DETAILS_SAVE" onSaved={toMain} onCancel={toMain} />
      </aside>
    );
  }

  if (view === 'advanced') {
    return (
      <aside className="vf-ap-side" key="advanced">
        <SideHead onClose={close} focusRef={closeRef}>
          <button type="button" className="vf-ap-side-title" title={t('BACK')} onClick={toMain}>
            <i className="fa fa-angle-left" aria-hidden="true" /> {t('ADVANCED')}
          </button>
        </SideHead>
        {options.twoModels && <SpeechModelPick />}
        <div className="vf-ap-side-end is-check">
          <div className="vf-ap-side-label">{i18n.t('VOICE_FOLLOW.HW_TITLE')}</div>
          <HwCheck />
        </div>
      </aside>
    );
  }

  return (
    <aside className="vf-ap-side is-main" key="main" aria-label={t('TITLE')}>
      <SideHead onClose={close} focusRef={closeRef}>
        <div className="vf-ap-side-title" role="heading" aria-level={2}>
          {t('HEAD')}
        </div>
      </SideHead>
      <TranslitPick options={options} />
      <ScrollModeRow options={options} />
      <PaathEarlyPick options={options} />
      <PauseSlidePick options={options} />
      <div className="vf-ap-side-end">
        {request.filled && (
          <button
            type="button"
            className="vf-ap-who"
            title={i18n.t('VOICE_FOLLOW.DETAILS_EDIT_TITLE')}
            aria-label={`${i18n.t('VOICE_FOLLOW.DETAILS_EDIT_TITLE')}: ${savedAutopilotDetails().gurdwara}`}
            onClick={() => onView('details')}
          >
            <i className="fa fa-map-marker" aria-hidden="true" />
            <span className="vf-ap-who-text">
              <span className="vf-ap-side-note">{i18n.t('VOICE_FOLLOW.DETAILS_SAVED')}</span>
              {savedAutopilotDetails().gurdwara}
            </span>
            <svg className="vf-ap-who-edit" viewBox="0 0 24 24" aria-hidden="true">
              <path d="M4 20l1-4.5L16.5 4a2.1 2.1 0 0 1 3 0l.5.5a2.1 2.1 0 0 1 0 3L8.5 19 4 20zM14 6.5l3.5 3.5" />
            </svg>
          </button>
        )}
        <button type="button" className="vf-ap-more" onClick={() => onView('advanced')}>
          {t('ADVANCED')} <i className="fa fa-angle-right" aria-hidden="true" />
        </button>
      </div>
    </aside>
  );
};
AutopilotSettingsPanel.propTypes = {
  view: PropTypes.oneOf(['main', 'advanced', 'details']).isRequired,
  onView: PropTypes.func.isRequired,
};

export default AutopilotSettingsPanel;
