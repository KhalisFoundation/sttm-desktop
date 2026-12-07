import React, { useEffect, useRef, useState } from 'react';
import PropTypes from 'prop-types';
import { useStoreState, useStoreActions } from 'easy-peasy';
import { i18n } from '../../../common/i18n';
import { classNames } from '../../../common/utils';

// Voice Autopilot's own options, behind a gear on the Autopilot tab, so they no longer sit in the
// main Settings list. Each row writes the same user setting as before, so every reaction to it
// (saving clips, the network API) is unchanged. Diwan recording stays in main Settings: it runs
// even when Autopilot is off, and the recording chip links to it there.
const Switch = ({ id, on, onChange }) => (
  <button
    type="button"
    id={id}
    role="switch"
    aria-checked={!!on}
    className={classNames('vf-sw', on && 'vf-sw-on')}
    onClick={() => onChange(!on)}
  />
);
Switch.propTypes = { id: PropTypes.string, on: PropTypes.bool, onChange: PropTypes.func };

const Row = ({ id, title, note, on, onChange }) => (
  <div className="vf-menu-row">
    <label htmlFor={id}>
      <span className="vf-menu-title">{title}</span>
      {note && <span className="vf-menu-note">{note}</span>}
    </label>
    <Switch id={id} on={on} onChange={onChange} />
  </div>
);
Row.propTypes = {
  id: PropTypes.string,
  title: PropTypes.string,
  note: PropTypes.string,
  on: PropTypes.bool,
  onChange: PropTypes.func,
};

const AutopilotSettingsMenu = () => {
  const [open, setOpen] = useState(false);
  const ref = useRef(null);
  const { autopilotTransliteration, improveVoiceFollow, networkControlApi } = useStoreState(
    (state) => state.userSettings,
  );
  const { setAutopilotTransliteration, setImproveVoiceFollow, setNetworkControlApi } =
    useStoreActions((actions) => actions.userSettings);

  useEffect(() => {
    if (!open) return undefined;
    const onDown = (e) => {
      if (ref.current && !ref.current.contains(e.target)) setOpen(false);
    };
    const onKey = (e) => {
      if (e.key === 'Escape') setOpen(false);
    };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  // Dot on the gear when an option differs from its default, so its state shows while closed.
  const changed = !!autopilotTransliteration || improveVoiceFollow === false || !!networkControlApi;
  const t = (k) => i18n.t(`VOICE_FOLLOW.MENU.${k}`);

  return (
    <div className="vf-menu" ref={ref}>
      <button
        type="button"
        id="vf-settings-gear"
        className={classNames('vf-gear', open && 'vf-gear-open', changed && 'vf-gear-dot')}
        title={t('TITLE')}
        aria-haspopup="true"
        aria-expanded={open}
        onClick={(e) => {
          e.stopPropagation();
          setOpen(!open);
        }}
      >
        <i className="fa fa-cog" aria-hidden="true" />
      </button>
      {open && (
        <div className="vf-menu-pop" role="dialog" aria-label={t('TITLE')}>
          <div className="vf-menu-head">{t('TITLE')}</div>
          <div className="vf-menu-section">{t('ON_SCREEN')}</div>
          <Row
            id="vf-opt-translit"
            title={t('TRANSLIT')}
            note={t('TRANSLIT_NOTE')}
            on={!!autopilotTransliteration}
            onChange={setAutopilotTransliteration}
          />
          <div className="vf-menu-section">{t('HELP_IMPROVE')}</div>
          <Row
            id="vf-opt-clips"
            title={t('KEEP_CLIPS')}
            note={t('KEEP_CLIPS_NOTE')}
            on={improveVoiceFollow !== false}
            onChange={setImproveVoiceFollow}
          />
          <div className="vf-menu-section">{t('ADVANCED')}</div>
          <Row
            id="vf-opt-network"
            title={t('NETWORK')}
            note={t('NETWORK_NOTE')}
            on={!!networkControlApi}
            onChange={setNetworkControlApi}
          />
        </div>
      )}
    </div>
  );
};

export default AutopilotSettingsMenu;
