import React, { useEffect, useRef, useState } from 'react';
import PropTypes from 'prop-types';
import { useStoreState, useStoreActions } from 'easy-peasy';
import { i18n } from '../../../common/i18n';
import { classNames } from '../../../common/utils';

// Voice Autopilot's own options, behind a gear on the Autopilot tab, so they no longer sit in the
// main Settings list. Each control writes the same user setting as before, so every reaction to it
// (the network API) is unchanged. Diwan recording stays in main Settings: it runs
// even when Autopilot is off, and the recording chip links to it there.
const Chip = ({ id, label, tip, on, onChange }) => (
  <button
    type="button"
    id={id}
    role="switch"
    aria-checked={!!on}
    title={tip}
    className={classNames('vf-chip', on && 'vf-chip-on')}
    onClick={() => onChange(!on)}
  >
    {on && <i className="fa fa-check" aria-hidden="true" />}
    {label}
  </button>
);
Chip.propTypes = {
  id: PropTypes.string,
  label: PropTypes.string,
  tip: PropTypes.string,
  on: PropTypes.bool,
  onChange: PropTypes.func,
};

const Row = ({ id, label, tip, on, onChange }) => (
  <div className="vf-menu-row" title={tip}>
    <label htmlFor={id}>{label}</label>
    <button
      type="button"
      id={id}
      role="switch"
      aria-checked={!!on}
      className={classNames('vf-sw', on && 'vf-sw-on')}
      onClick={() => onChange(!on)}
    />
  </div>
);
Row.propTypes = Chip.propTypes;

const AutopilotSettingsMenu = () => {
  const [open, setOpen] = useState(false);
  const ref = useRef(null);
  const [advancedOpen, setShowAdvanced] = useState(false);
  const { autopilotTransliteration, autopilotEnglish, networkControlApi } = useStoreState(
    (state) => state.userSettings,
  );
  const { setAutopilotTransliteration, setAutopilotEnglish, setNetworkControlApi } =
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
  const changed = !!autopilotTransliteration || !!autopilotEnglish || !!networkControlApi;
  const t = (k) => i18n.t(`VOICE_FOLLOW.MENU.${k}`);
  const showAdvanced = advancedOpen || !!networkControlApi;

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
          <div className="vf-menu-section">{t('SHOW')}</div>
          <div className="vf-chips">
            <Chip
              id="vf-opt-translit"
              label={t('TRANSLIT')}
              tip={t('TRANSLIT_TIP')}
              on={!!autopilotTransliteration}
              onChange={setAutopilotTransliteration}
            />
            <Chip
              id="vf-opt-english"
              label={t('ENGLISH')}
              tip={t('ENGLISH_TIP')}
              on={!!autopilotEnglish}
              onChange={setAutopilotEnglish}
            />
          </div>
          <div className="vf-menu-rule" />
          {/* Advanced: folded away unless opened, or already on. */}
          <button
            type="button"
            id="vf-advanced-toggle"
            className="vf-advanced-toggle"
            aria-expanded={showAdvanced}
            onClick={() => setShowAdvanced(!showAdvanced)}
          >
            <i className={`fa fa-angle-${showAdvanced ? 'down' : 'right'}`} aria-hidden="true" />
            {t('ADVANCED')}
          </button>
          {showAdvanced && (
            <Row
              id="vf-opt-network"
              label={t('NETWORK')}
              tip={t('NETWORK_TIP')}
              on={!!networkControlApi}
              onChange={setNetworkControlApi}
            />
          )}
        </div>
      )}
    </div>
  );
};

export default AutopilotSettingsMenu;
