import React from 'react';
import PropTypes from 'prop-types';
import { useStoreState } from 'easy-peasy';

import Setting from './Setting';
import { convertToCamelCase } from '../../common/utils';
import { i18n } from '../../common/i18n';

const remote = require('@electron/remote');

const { store } = remote.require('./app');

const SettingsFactory = ({ subCategory }) => {
  const settingsDOM = [];
  const userSettings = useStoreState((state) => state.userSettings);
  const { autopilotLevel } = useStoreState((state) => state.app);

  Object.keys(subCategory.settingObjs).forEach((settingKey, settingIndex) => {
    const { addonObj, addon, condition, conditionValue } = subCategory.settingObjs[settingKey];

    // Nothing to switch off where Khalis Autopilot is not offered.
    if (
      ['voice-follow-enabled', 'autopilot-recording'].includes(settingKey) &&
      autopilotLevel === 'off'
    )
      return;
    // The recording switch belongs to Khalis Autopilot: gone while that is switched off.
    if (settingKey === 'autopilot-recording' && userSettings.voiceFollowEnabled === false) return;

    if (condition) {
      if (userSettings[convertToCamelCase(condition)] !== conditionValue) {
        return;
      }
    }

    const addonMarkup = [];

    if (addon) {
      addonObj.forEach((add, index) => {
        addonMarkup.push(
          <Setting
            key={`setting-addon-${index}`}
            settingObj={add}
            stateVar={convertToCamelCase(addon[index])}
            stateFunction={`set${convertToCamelCase(addon[index], true)}`}
          />,
        );
      });
    }

    settingsDOM.push(
      <div className="control-item" id={settingKey} key={settingIndex}>
        {/* 1. Push the Addon first */}
        {addon && addonMarkup}

        {/* 2. Then add title, 3. notes and default value text. A long note goes on its own
            line under the title (notesBelow) so it never squeezes the title into a column. */}
        {subCategory.settingObjs[settingKey].notesBelow ? (
          <span className="control-item-stack">
            <span>{i18n.t(`SETTINGS.${subCategory.settingObjs[settingKey].title}`)}</span>
            <span className="notes">
              {i18n.t(`SETTINGS.${subCategory.settingObjs[settingKey].notes}`)}
            </span>
          </span>
        ) : (
          <>
            <span>
              {subCategory.settingObjs[settingKey].title &&
                i18n.t(`SETTINGS.${subCategory.settingObjs[settingKey].title}`)}
            </span>
            <span className="notes">
              {subCategory.settingObjs[settingKey].notes &&
                i18n.t(`SETTINGS.${subCategory.settingObjs[settingKey].notes}`)}
              {subCategory.settingObjs[settingKey].type === 'range' &&
                `(Default: ${subCategory.settingObjs[settingKey].initialValue})`}
              {subCategory.settingObjs[settingKey].store &&
                store.get(subCategory.settingObjs[settingKey].store)}
            </span>
          </>
        )}

        {/* 4. Push the setting input */}
        <Setting
          settingObj={subCategory.settingObjs[settingKey]}
          stateVar={convertToCamelCase(settingKey)}
          stateFunction={`set${convertToCamelCase(settingKey, true)}`}
        />
      </div>,
    );

    // 5. A note for the selected value, on its own line under the setting
    const { valueNotes } = subCategory.settingObjs[settingKey];
    const valueNote = valueNotes && valueNotes[userSettings[convertToCamelCase(settingKey)]];
    if (valueNote) {
      settingsDOM.push(
        <div className="control-item-note notes" key={`${settingIndex}-note`}>
          {i18n.t(`SETTINGS.${valueNote}`)}
        </div>,
      );
    }
  });
  return settingsDOM;
};

const Categories = ({ category }) => {
  const categoriesDOM = [];
  Object.keys(category.subCatObjs).forEach((subCat, scIndex) => {
    categoriesDOM.push(
      <div key={`control-${scIndex}`} className={`controls-container`} id={`settings-${subCat}`}>
        <h4>{i18n.t(`SETTINGS.${category.subCatObjs[subCat].title}`)}</h4>
        <SettingsFactory subCategory={category.subCatObjs[subCat]} />
      </div>,
    );
  });

  return categoriesDOM;
};

SettingsFactory.prototypes = {
  subCategory: PropTypes.object,
};

Categories.propTypes = {
  category: PropTypes.object,
};

export default Categories;
