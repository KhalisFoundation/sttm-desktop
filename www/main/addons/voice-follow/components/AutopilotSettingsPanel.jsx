// Khalis Autopilot's options while it is not listening: beside the start screen, opened by the gear on the
// Autopilot tab. Three views: the main ones, the advanced ones (also opened by the computer check's tick),
// and the form to edit the Gurdwara Sahib details.
import React from 'react';
import PropTypes from 'prop-types';
import { useStoreState } from 'easy-peasy';
import { i18n } from '../../../common/i18n';
import { savedAutopilotDetails } from '../../../gradual-releases/autopilot';
import DetailsForm from './DetailsForm';
import HwCheck from './HwCheck';
import {
  PaathEarlyPick,
  ScrollModeRow,
  SpeechModelPick,
  TranslitPick,
  useAutopilotOptions,
} from './autopilotOptions';

const t = (key) => i18n.t(`VOICE_FOLLOW.MENU.${key}`);

const AutopilotSettingsPanel = ({ view, onView }) => {
  const options = useAutopilotOptions();
  // Changes with every save, so the name below is always the saved one.
  const request = useStoreState((state) => state.app.autopilotRequest);
  const toMain = () => onView('main');

  if (view === 'details') {
    return (
      <aside className="vf-ap-side" key="details">
        <div className="vf-ap-side-title" role="heading" aria-level={2}>
          {i18n.t('VOICE_FOLLOW.DETAILS_EDIT_TITLE')}
        </div>
        <DetailsForm button="DETAILS_SAVE" onSaved={toMain} onCancel={toMain} />
      </aside>
    );
  }

  if (view === 'advanced') {
    return (
      <aside className="vf-ap-side" key="advanced">
        <button type="button" className="vf-ap-side-title" title={t('BACK')} onClick={toMain}>
          <i className="fa fa-angle-left" aria-hidden="true" /> {t('ADVANCED')}
        </button>
        {options.twoModels && <SpeechModelPick />}
        <div className="vf-ap-side-end is-check">
          <div className="vf-ap-side-label">{i18n.t('VOICE_FOLLOW.HW_TITLE')}</div>
          <HwCheck />
        </div>
      </aside>
    );
  }

  return (
    <aside className="vf-ap-side" key="main" aria-label={t('TITLE')}>
      <TranslitPick options={options} />
      <ScrollModeRow options={options} />
      <PaathEarlyPick options={options} />
      <div className="vf-ap-side-end">
        {request.filled && (
          <div className="vf-ap-who">
            <i className="fa fa-map-marker" aria-hidden="true" />
            <span className="vf-ap-who-text">
              <span className="vf-ap-side-note">{i18n.t('VOICE_FOLLOW.DETAILS_SAVED')}</span>
              {savedAutopilotDetails().gurdwara}
            </span>
            <button
              type="button"
              className="vf-ap-who-edit"
              title={i18n.t('VOICE_FOLLOW.DETAILS_EDIT_TITLE')}
              aria-label={i18n.t('VOICE_FOLLOW.DETAILS_EDIT_TITLE')}
              onClick={() => onView('details')}
            >
              <svg viewBox="0 0 24 24" aria-hidden="true">
                <path d="M4 20l1-4.5L16.5 4a2.1 2.1 0 0 1 3 0l.5.5a2.1 2.1 0 0 1 0 3L8.5 19 4 20zM14 6.5l3.5 3.5" />
              </svg>
            </button>
          </div>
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
