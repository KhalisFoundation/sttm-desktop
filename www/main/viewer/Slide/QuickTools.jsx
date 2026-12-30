import React from 'react';
import PropTypes from 'prop-types';
import { useStoreActions, useStoreState } from 'easy-peasy';

import { convertToCamelCase } from '../../common/utils';
import { i18n } from '../../common/i18n';
import { BASE_BANI_OPTIONS } from '../../banidb/constants';
import { track } from '../../common/analytics';

global.platform = require('../../desktop_scripts');

const QuickTools = ({ isMiscSlide, hasInstructions, hasTranslation, hasGurmukhi }) => {
  const userSettings = useStoreState((state) => state.userSettings);

  const { quickToolsOpen } = useStoreState((state) => state.viewerSettings);
  const { setQuickToolsOpen } = useStoreActions((state) => state.viewerSettings);

  // Read straight from the settings: a copy kept here could bring back rows from before a
  // Waheguru or announcement slide.
  const baniOrder = isMiscSlide
    ? ['announcements']
    : ['gurbani', userSettings.content1, userSettings.content2, userSettings.content3];
  if (!isMiscSlide && hasInstructions) baniOrder.push('instructions');

  const dropdownLabel = (option) => {
    if (option.includes('gurbani')) {
      return i18n.t(`QUICK_TOOLS.BANI`);
    }
    if (option.includes('teeka')) {
      return i18n.t(`QUICK_TOOLS.TEEKA`);
    }
    if (option.includes('translation')) {
      return i18n.t(`QUICK_TOOLS.TRANSLATION`);
    }
    if (option.includes('transliteration')) {
      return i18n.t(`QUICK_TOOLS.TRANSLITERATION`);
    }
    return '';
  };

  const quickToolsModifiers = [
    {
      name: 'visibility',
      actionName: 'Visibility',
    },
    {
      name: 'minus',
      actionName: 'FontSize',
    },
    {
      name: 'plus',
      actionName: 'FontSize',
    },
  ];

  const createGlobalPlatformObj = (name, toolname, index, action) => {
    let payload;
    let actionName;
    let stateName;
    const maxFontSize = 20;
    const minFontSize = 1;

    if (toolname === 'instructions') {
      stateName = `instructions${action}`;
      actionName = `setInstructions${action}`;
    } else if (index > 0) {
      stateName = `content${index}${action}`;
      actionName = `setContent${index}${action}`;
    } else {
      stateName = `${toolname}${action}`;
      actionName = `set${convertToCamelCase(`${toolname}-${action}`, true)}`;
    }

    const currentFontSize = parseInt(userSettings[stateName], 10);

    if (name === 'visibility') {
      payload = !userSettings[stateName];
    } else if (name === 'minus') {
      payload = currentFontSize > minFontSize ? currentFontSize - 1 : minFontSize;
    } else if (name === 'plus') {
      payload = currentFontSize < maxFontSize ? currentFontSize + 1 : maxFontSize;
    }
    // If payload does not change, return null to prevent unnecessary state updates
    if (payload === userSettings[stateName]) {
      return null;
    }

    return {
      actionName,
      payload,
      settingType: 'userSettings',
    };
  };

  const getIconClassName = (name, index, action) => {
    if (index > 0 && name === 'visibility')
      return userSettings[`content${index}${action}`] ? 'fa fa-eye' : 'fa fa-eye-slash';
    if (name === 'minus') return 'fa fa-minus-circle';
    if (name === 'plus') return 'fa fa-plus-circle';
    return '';
  };

  const hide = (name, toolName) =>
    name === 'visibility' && ['gurbani', 'announcements', 'instructions'].includes(toolName)
      ? 'quicktool-icons-hidden'
      : '';

  const bakeIcons = (toolName, index, icons) =>
    icons.map(({ name, actionName }) => (
      <div key={name} className={`quicktool-icons ${hide(name, toolName)}`}>
        <i
          className={getIconClassName(name, index, actionName)}
          onClick={() => {
            const globalObj = createGlobalPlatformObj(name, toolName, index, actionName);
            if (globalObj) {
              track('display', 'quick-tools', `${toolName}-${name}`);
              global.platform.ipc.send('update-global-setting', JSON.stringify(globalObj));
            }
          }}
        />
      </div>
    ));

  const handleQuickTools = (order, index) => {
    if (order === 'gurbani' || order === 'announcements') {
      return <div>{dropdownLabel(order)}</div>;
    }
    if (order === 'instructions') {
      return <div>Instructions</div>;
    }

    // The same full list on every pangti: the row is a standing choice, and a list that followed the
    // current pangti lost the chosen language and showed another one in its place.
    const markup = BASE_BANI_OPTIONS.map((optionObj, optionIndex) => (
      <optgroup key={`option-${optionIndex}`} label={dropdownLabel(optionObj.label)}>
        {optionObj.options.map((optionName, nameIndex) => (
          <option key={`option-name-${nameIndex}`} value={optionName.id}>
            {optionName.text}
          </option>
        ))}
      </optgroup>
    ));
    return (
      <>
        <div>{dropdownLabel(order)}</div>
        <select
          value={order}
          onChange={(event) => {
            track('display', 'quick-tools', `content${index}`, event.target.value);
            global.platform.ipc.send(
              'update-global-setting',
              JSON.stringify({
                actionName: `setContent${index}`,
                payload: event.target.value,
                settingType: 'userSettings',
              }),
            );
          }}
        >
          {markup}
        </select>
      </>
    );
  };

  return (
    <div className={`slide-quicktools ${!userSettings.quickTools ? 'hide-quicktools' : ''}`.trim()}>
      <div className="quicktool-header" onClick={() => setQuickToolsOpen(!quickToolsOpen)}>
        Quick Tools
        <i className={`fa fa-caret-${quickToolsOpen ? 'up' : 'down'}`}></i>
      </div>
      {quickToolsOpen && (
        <div className={`quicktool-body quicktool-${isMiscSlide ? 'announcement' : 'gurbani'}`}>
          {baniOrder.map((order, index) => {
            const shouldShow =
              order === 'gurbani' ||
              order === 'announcements' ||
              (order === 'instructions' && hasInstructions) ||
              ((order.includes('translation') || order.includes('teeka')) && hasTranslation) ||
              (order.includes('transliteration') && hasGurmukhi);
            if (!shouldShow) return null;
            return (
              <div key={`item-${index}`} className="quicktool-item">
                {handleQuickTools(order, index)}
                <div className="quicktool-icons">
                  {bakeIcons(order, index, quickToolsModifiers)}
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
};

QuickTools.propTypes = {
  isMiscSlide: PropTypes.bool,
  hasInstructions: PropTypes.bool,
  hasTranslation: PropTypes.bool,
  hasGurmukhi: PropTypes.bool,
};

export default QuickTools;
