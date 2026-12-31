import React, { useEffect, useState } from 'react';
import PropTypes from 'prop-types';
import { useStoreState, useStoreActions } from 'easy-peasy';
import Pane from '../../../common/sttm-ui/pane/Pane';
import SearchContent from './SearchContent';
import SearchFooter from './SearchFooter';
import SearchHeader from './SearchHeader';
import { classNames } from '../../../common/utils';
import { i18n } from '../../../common/i18n';
import { setAutopilotSlot } from '../../../addons/voice-follow/components/autopilotSlot';
import AudioCaptureIcon from '../../../addons/voice-follow/components/AudioCaptureIcon';
import useAutopilotAccess from '../../../addons/voice-follow/components/useAutopilotAccess';
import { screenFor } from '../../../addons/voice-follow/access';
import AutopilotGate from '../../../addons/voice-follow/components/AutopilotGate';
import AutopilotWelcome, {
  readWelcomed,
} from '../../../addons/voice-follow/components/AutopilotWelcome';
import AutopilotIntro from '../../../addons/voice-follow/components/AutopilotIntro';
import AutopilotSettingsMenu from '../../../addons/voice-follow/components/AutopilotSettingsMenu';

// Autopilot tab: Voice-Follow renders its live view into this slot (see autopilotSlot.js).
const AutopilotContent = () => <div className="vf-autopilot-slot" ref={setAutopilotSlot} />;

// The label shimmers whenever the Autopilot tab is not the open one; the NEW chip shows only until the
// tab is first opened.
const TAB_SEEN_KEY = 'vfTabSeen';
const readTabSeen = () => {
  try {
    return window.localStorage.getItem(TAB_SEEN_KEY) === '1';
  } catch (_) {
    return false;
  }
};

// tabsEnd: shown at the right end of the tabs row (single display puts its minimize button there).
const SearchPane = ({ className, tabsEnd }) => {
  const { autopilotEnabled, autopilotLive, autopilotLevel, autopilotPresence } = useStoreState(
    (state) => state.app,
  );
  const isAsking = ['ask', 'unanswered', 'urgent'].includes(autopilotPresence);
  const { setAutopilotEnabled } = useStoreActions((actions) => actions.app);
  const { access, showAutopilot } = useAutopilotAccess();
  const isOpen = access === 'open';
  const isAutopilot = showAutopilot && autopilotEnabled;
  const [tabSeen, setTabSeen] = useState(readTabSeen);
  useEffect(() => {
    if (!isAutopilot || tabSeen) return;
    setTabSeen(true);
    try {
      window.localStorage.setItem(TAB_SEEN_KEY, '1');
    } catch (_) {
      // private storage: the look simply returns next launch
    }
  }, [isAutopilot, tabSeen]);
  const isNew = !isAutopilot && !tabSeen;
  // The first time on the Autopilot tab, a short welcome comes before anything else (access.js).
  const [welcomed, setWelcomed] = useState(readWelcomed);
  const screen = screenFor(access, welcomed);

  return (
    <div
      className={classNames(
        'pane-container search-pane',
        showAutopilot && 'has-tabs',
        isAutopilot && 'autopilot-pane',
        className,
      )}
    >
      {showAutopilot && (
        <div className="pane-header search-pane-tabs" role="tablist">
          <a
            role="tab"
            aria-selected={!isAutopilot}
            className={classNames('search-pane-tab', !isAutopilot && 'search-pane-tab-active')}
            onClick={() => setAutopilotEnabled(false)}
          >
            <i className="fa fa-search" aria-hidden="true" />
            <span>Search</span>
          </a>
          <a
            role="tab"
            aria-selected={isAutopilot}
            className={classNames(
              'search-pane-tab',
              isAutopilot && 'search-pane-tab-active',
              !isAutopilot && 'vf-tab-shimmer',
              isNew && 'vf-tab-new',
            )}
            onClick={() => setAutopilotEnabled(true)}
          >
            <AudioCaptureIcon />
            <span className="vf-tab-label">{i18n.t('VOICE_FOLLOW.TAB_LABEL')}</span>
            <span className="vf-tab-beta">{i18n.t('VOICE_FOLLOW.BETA')}</span>
            {isNew && <span className="vf-tab-chip">New</span>}
            {isOpen && autopilotLive && (
              <span
                className={classNames('search-pane-tab-live', isAsking && 'is-asking')}
                title={i18n.t(`VOICE_FOLLOW.PRESENCE.${isAsking ? 'TITLE' : 'LISTENING'}`)}
              />
            )}
            {(isOpen || autopilotLevel === 'open') && !isAutopilot && (
              <AutopilotIntro onStart={() => setAutopilotEnabled(true)} />
            )}
          </a>
          {/* Not listening: the gear is in the pane (AutopilotSettingsToggle in VoiceFollow.jsx). */}
          {isAutopilot && isOpen && welcomed && autopilotLive && <AutopilotSettingsMenu />}
          {!isAutopilot && <AutopilotSettingsMenu searchOnly />}
          {tabsEnd}
        </div>
      )}
      {isAutopilot && screen === 'welcome' && <AutopilotWelcome onDone={() => setWelcomed(true)} />}
      {isAutopilot && screen === 'gate' && <AutopilotGate access={access} />}
      {isAutopilot && screen === 'autopilot' && <Pane content={AutopilotContent} />}
      {!isAutopilot && <Pane header={SearchHeader} content={SearchContent} footer={SearchFooter} />}
    </div>
  );
};

SearchPane.propTypes = {
  className: PropTypes.string,
  tabsEnd: PropTypes.node,
};

export default SearchPane;
