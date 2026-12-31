// Khalis Autopilot's own options while it listens, behind a gear on the Autopilot tab. While it does not
// listen the gear opens them beside the start screen instead (AutopilotSettingsPanel.jsx).
import React, { useEffect, useRef, useState } from 'react';
import { useStoreState, useStoreActions } from 'easy-peasy';
import { i18n } from '../../../common/i18n';
import { classNames } from '../../../common/utils';
import {
  PaathEarlyPick,
  ScrollModeRow,
  SpeechModelPick,
  TranslitPick,
  useAutopilotOptions,
  useOptionsChanged,
} from './autopilotOptions';

const AutopilotSettingsMenu = () => {
  const [open, setOpen] = useState(false);
  const ref = useRef(null);
  const [showAdvanced, setShowAdvanced] = useState(false);
  const options = useAutopilotOptions();
  const { twoModels } = options;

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

  const changed = useOptionsChanged(options);
  const t = (k, vars) => i18n.t(`VOICE_FOLLOW.MENU.${k}`, vars);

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
          <TranslitPick options={options} />
          <div className="vf-menu-rule" />
          <ScrollModeRow options={options} />
          <PaathEarlyPick options={options} />
          {/* Advanced: folded away until opened (the gear's dot tells when something in it is changed). */}
          {twoModels && (
            <>
              <div className="vf-menu-rule" />
              <button
                type="button"
                id="vf-advanced-toggle"
                className="vf-advanced-toggle"
                aria-expanded={showAdvanced}
                onClick={() => setShowAdvanced(!showAdvanced)}
              >
                <i
                  className={`fa fa-angle-${showAdvanced ? 'down' : 'right'}`}
                  aria-hidden="true"
                />
                {t('ADVANCED')}
              </button>
              {showAdvanced && <SpeechModelPick />}
            </>
          )}
        </div>
      )}
    </div>
  );
};

// The gear while it does not listen: opens and closes the settings beside the start screen.
export const AutopilotSettingsToggle = () => {
  const view = useStoreState((state) => state.app.autopilotSettingsView);
  const setView = useStoreActions((actions) => actions.app.setAutopilotSettingsView);
  const changed = useOptionsChanged(useAutopilotOptions());
  const title = i18n.t(`VOICE_FOLLOW.MENU.${view ? 'CLOSE' : 'TITLE'}`);
  return (
    <div className="vf-menu">
      <button
        type="button"
        id="vf-settings-toggle"
        className={classNames('vf-gear', view && 'vf-gear-open', !view && changed && 'vf-gear-dot')}
        title={title}
        aria-label={title}
        aria-expanded={!!view}
        onClick={() => setView(view ? '' : 'main')}
      >
        {/* Keyed: Font Awesome swaps the icon for an svg, which React cannot change in place. */}
        <span key={view ? 'close' : 'open'}>
          <i className={`fa ${view ? 'fa-times' : 'fa-cog'}`} aria-hidden="true" />
        </span>
      </button>
    </div>
  );
};

export default AutopilotSettingsMenu;
