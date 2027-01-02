// Khalis Autopilot's own options while it listens, behind a gear on the Autopilot tab. While it does not
// listen the gear opens them beside the start screen instead (AutopilotSettingsPanel.jsx). On the Search
// tab the same gear holds only the options that also work without Autopilot (searchOnly).
import React, { useEffect, useRef, useState } from 'react';
import PropTypes from 'prop-types';
import { useStoreState, useStoreActions } from 'easy-peasy';
import { i18n } from '../../../common/i18n';
import { classNames } from '../../../common/utils';
import {
  PaathEarlyPick,
  PauseSlidePick,
  ScrollModeRow,
  SpeechModelPick,
  TranslitPick,
  useAutopilotOptions,
  useOptionsChanged,
} from './autopilotOptions';

const AutopilotSettingsMenu = ({ searchOnly }) => {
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

  const anyChanged = useOptionsChanged(options);
  const changed = searchOnly ? options.translit !== 'none' : anyChanged;
  const t = (k, vars) => i18n.t(`VOICE_FOLLOW.MENU.${k}`, vars);
  const title = t(searchOnly ? 'SEARCH_TITLE' : 'TITLE');

  return (
    <div className="vf-menu" ref={ref}>
      <button
        type="button"
        id={searchOnly ? 'vf-search-settings-gear' : 'vf-settings-gear'}
        className={classNames('vf-gear', open && 'vf-gear-open', changed && 'vf-gear-dot')}
        title={title}
        aria-label={title}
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
        <div className="vf-menu-pop" role="dialog" aria-label={title}>
          <TranslitPick options={options} />
          <div className="vf-menu-rule" />
          <ScrollModeRow options={options} />
          {!searchOnly && <PaathEarlyPick options={options} />}
          {!searchOnly && <PauseSlidePick options={options} />}
          {/* Advanced: folded away until opened (the gear's dot tells when something in it is changed). */}
          {!searchOnly && twoModels && (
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

AutopilotSettingsMenu.propTypes = { searchOnly: PropTypes.bool };

// The gear while it does not listen, at the top right of the start screen: opens the settings beside it.
// Hidden while they are open; closing them brings the focus back to it.
export const AutopilotSettingsToggle = () => {
  const view = useStoreState((state) => state.app.autopilotSettingsView);
  const setView = useStoreActions((actions) => actions.app.setAutopilotSettingsView);
  const changed = useOptionsChanged(useAutopilotOptions());
  const gear = useRef(null);
  const lastView = useRef(view);
  useEffect(() => {
    if (lastView.current && !view && gear.current) gear.current.focus();
    lastView.current = view;
  }, [view]);
  if (view) return null;
  const title = i18n.t('VOICE_FOLLOW.MENU.TITLE');
  return (
    <button
      type="button"
      id="vf-settings-toggle"
      ref={gear}
      className={classNames('vf-gear', 'vf-ap-gear', changed && 'vf-gear-dot')}
      title={title}
      aria-label={title}
      aria-expanded={false}
      onClick={() => setView('main')}
    >
      <i className="fa fa-cog" aria-hidden="true" />
    </button>
  );
};

export default AutopilotSettingsMenu;
