import React, { useState } from 'react';

import PropTypes from 'prop-types';
import { useStoreState } from 'easy-peasy';
import { i18n } from '../../common/i18n';
import { track } from '../../common/analytics';

const SettingsNav = ({ settingsNavObj }) => {
  const [activeTab, setActiveTab] = useState('slide-layout');
  const { dataRecording } = useStoreState((state) => state.userSettings);

  const isActiveClass = (activeCategory) => {
    switch (activeCategory) {
      case 'slide-layout':
        return activeTab === 'slide-layout' ? 'settings-nav-active' : '';
      case 'app-settings':
        return activeTab === 'app-settings' ? 'settings-nav-active' : '';
      case 'bani-and-languages':
        return activeTab === 'bani-and-languages' ? 'settings-nav-active' : '';
      case 'teleprompter-settings':
        return activeTab === 'teleprompter-settings' ? 'settings-nav-active' : '';
      case 'recording-settings':
        return activeTab === 'recording-settings' ? 'settings-nav-active' : '';
      default:
        return activeTab === 'slide-layout' ? 'settings-nav-active' : '';
    }
  };

  const settingNavItems = [];
  Object.keys(settingsNavObj).forEach((category, index) => {
    if (category === 'recording-settings' && dataRecording !== true) return;
    const { title } = settingsNavObj[category];
    settingNavItems.push(
      <span
        className={isActiveClass(category)}
        key={`settings-item-heading-${index}`}
        onClick={() => {
          document.getElementById(category).scrollIntoView({
            // Taller than the window: from its start, where the address is.
            block: category === 'teleprompter-settings' ? 'start' : 'center',
            behavior: 'smooth',
          });
          setActiveTab(category);
          track('setting', 'settings-section', category);
        }}
      >
        {i18n.t(`SETTINGS.${title}`)}
      </span>,
    );
  });
  return <div className="settings-nav"> {settingNavItems} </div>;
};

SettingsNav.propTypes = {
  settingsNavObj: PropTypes.object,
};

export default SettingsNav;
