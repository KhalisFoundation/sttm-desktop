import React from 'react';
import { useStoreState, useStoreActions } from 'easy-peasy';
import { classNames } from '../../common/utils';
import { track } from '../../common/analytics';
import AudioCaptureIcon from '../../addons/voice-follow/components/AudioCaptureIcon';
import useAutopilotAccess from '../../addons/voice-follow/components/useAutopilotAccess';

export const singleDisplayFooter = () => {
  const { singleDisplayActiveTab } = useStoreState((state) => state.navigator);
  const { autopilotEnabled } = useStoreState((state) => state.app);
  const { showAutopilot } = useAutopilotAccess();
  // The same rule as the search pane's tabs: which of the two is open behind the first button.
  const isAutopilot = showAutopilot && autopilotEnabled;
  const { setSingleDisplayActiveTab } = useStoreActions((state) => state.navigator);
  const openSearchPane = () => {
    if (singleDisplayActiveTab !== 'search') {
      track('navigation', 'single-display-pane', 'search');
      setSingleDisplayActiveTab('search');
    }
  };

  const openShabadPane = () => {
    if (singleDisplayActiveTab !== 'shabad') {
      track('navigation', 'single-display-pane', 'shabad');
      setSingleDisplayActiveTab('shabad');
    }
  };
  const openOtherPane = () => {
    if (singleDisplayActiveTab !== 'other') {
      track('navigation', 'single-display-pane', 'other');
      setSingleDisplayActiveTab('other');
    }
  };
  const openHistoryPane = () => {
    if (singleDisplayActiveTab !== 'history') {
      track('navigation', 'single-display-pane', 'history');
      setSingleDisplayActiveTab('history');
    }
  };
  const openFavoritePane = () => {
    if (singleDisplayActiveTab !== 'favorite') {
      track('navigation', 'single-display-pane', 'favorite');
      setSingleDisplayActiveTab('favorite');
    }
  };

  return (
    <div className="single-display-switches">
      <button
        className={classNames('tab-switch', singleDisplayActiveTab === 'search' && 'active')}
        onClick={openSearchPane}
      >
        {/* Keyed: Font Awesome swaps the icon for an svg, which React cannot change in place. */}
        <span className="tab-switch-icon" key={isAutopilot ? 'autopilot' : 'search'}>
          {isAutopilot ? <AudioCaptureIcon size={20} /> : <i className="fa fa-search" />}
        </span>
      </button>
      <button
        className={classNames('tab-switch', singleDisplayActiveTab === 'history' && 'active')}
        onClick={openHistoryPane}
      >
        <i className="fa fa-history" />
      </button>
      <button
        className={classNames('tab-switch', singleDisplayActiveTab === 'shabad' && 'active')}
        onClick={openShabadPane}
      >
        <i className="fa fa-dot-circle-o" />
      </button>
      <button
        className={classNames('tab-switch', singleDisplayActiveTab === 'favorite' && 'active')}
        onClick={openFavoritePane}
      >
        <i className="fa fa-heart" />
      </button>
      <button
        className={classNames('tab-switch', singleDisplayActiveTab === 'other' && 'active')}
        onClick={openOtherPane}
      >
        <i className="fa fa-ellipsis-h" />
      </button>
    </div>
  );
};
