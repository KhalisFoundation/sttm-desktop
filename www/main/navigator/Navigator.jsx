import React from 'react';
import { useStoreState } from 'easy-peasy';
import SearchPane from './search/components/SearchPane';
import ShabadPane from './shabad/ShabadPane';
import { MiscPane } from './misc/components';
import ViewerPane from './viewer/ViewerPane';
import { Pane } from '../common/sttm-ui/pane';
import { singleDisplayContent, singleDisplayFooter, singleDisplayHeader } from './single-display';
import { useSlides } from '../common/hooks';
import { i18n } from '../common/i18n';
import useAutopilotAccess from '../addons/voice-follow/components/useAutopilotAccess';

const Navigator = () => {
  const { currentWorkspace } = useStoreState((state) => state.userSettings);

  const { minimizedBySingleDisplay, singleDisplayActiveTab } = useStoreState(
    (state) => state.navigator,
  );
  // The Search | Khalis Autopilot tabs are the search pane's header, so the title row would be a second one.
  const { showAutopilot } = useAutopilotAccess();
  const tabsAreHeader = showAutopilot && singleDisplayActiveTab === 'search';

  const {
    displayWaheguruSlide,
    displayMoolMantraSlide,
    displayBlankViewer,
    displayAnandSahibBhog,
  } = useSlides();

  let controllerMarkup = null;
  const isCurrentWorkSpaceSingleDisplay = currentWorkspace === i18n.t('WORKSPACES.SINGLE_DISPLAY');

  if (isCurrentWorkSpaceSingleDisplay) {
    controllerMarkup = (
      <div
        className={`single-display-controller ${
          minimizedBySingleDisplay ? 'single-display-minimize' : 'single-display-maximize'
        }`}
      >
        <Pane
          header={tabsAreHeader ? null : singleDisplayHeader}
          content={singleDisplayContent}
          footer={singleDisplayFooter}
          className="single-display-pane"
        />
      </div>
    );
  } else if (currentWorkspace === i18n.t('WORKSPACES.MULTI_PANE')) {
    controllerMarkup = (
      <div className="multipane-grid">
        <div className="shabad1-container">
          <ShabadPane multiPaneId={1} projectionSource />
        </div>
        <div className="shabad2-container">
          <ShabadPane multiPaneId={2} projectionSource />
        </div>
        <div className="shabad3-container">
          <ShabadPane multiPaneId={3} projectionSource />
        </div>
      </div>
    );
  } else {
    controllerMarkup = (
      <div className="navigator-row">
        <ShabadPane projectionSource />
        <MiscPane
          waheguruSlide={displayWaheguruSlide}
          moolMantraSlide={displayMoolMantraSlide}
          blankSlide={displayBlankViewer}
          anandSahibBhog={displayAnandSahibBhog}
        />
      </div>
    );
  }

  return (
    <>
      <div className={isCurrentWorkSpaceSingleDisplay ? 'single-display-viewer' : 'navigator-row'}>
        {!isCurrentWorkSpaceSingleDisplay && <SearchPane />}
        <ViewerPane />
      </div>
      {controllerMarkup}
    </>
  );
};

export default Navigator;
