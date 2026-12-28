import React from 'react';
import PropTypes from 'prop-types';
import { useStoreState } from 'easy-peasy';

import OverlaySetting from './OverlaySetting';
import { convertToCamelCase } from '../../common/utils';
import { savedSettings } from '../../common/store/user-settings/get-saved-user-settings';
import { i18n } from '../../common/i18n';

const { sidebar } = require('../../../configs/overlay.json');
const { overlayValue } = require('../../../obs/overlay-parts');

// The translation is in the language chosen in Settings, so its heading says which one it is.
const partTitle = (title) => {
  if (title !== 'TRANSLATION') return title;
  const language = savedSettings['translation-language'] || 'English';
  return `TRANSLATION_${language.toUpperCase()}`;
};

const SettingsFactory = ({ subCategory }) => {
  const settingsDOM = [];
  const baniOverlayState = useStoreState((state) => state.baniOverlay);

  Object.keys(subCategory.settingObjs).forEach((settingKey, settingIndex) => {
    // Some settings only do something in some layouts.
    const { layouts } = subCategory.settingObjs[settingKey];
    if (layouts && !layouts.includes(baniOverlayState.layout)) return;
    settingsDOM.push(
      <div
        className={`control-item control-${subCategory.settingObjs[settingKey].type}`}
        key={`factory-${settingIndex}`}
        id={settingKey}
      >
        <OverlaySetting
          settingObj={subCategory.settingObjs[settingKey]}
          stateVar={convertToCamelCase(settingKey)}
          stateFunction={`set${convertToCamelCase(settingKey, true)}`}
        />
      </div>,
    );
  });
  return settingsDOM;
};

const OverlayCategories = ({ category }) => {
  const categoriesDOM = [];
  const baniOverlayState = useStoreState((state) => state.baniOverlay);
  Object.keys(category.subCatObjs).forEach((subCat, scIndex) => {
    // A part of the overlay with a switch of its own: its look is only asked for while it is on.
    const { toggle } = category.subCatObjs[subCat];
    const isOn = !toggle || overlayValue(convertToCamelCase(toggle), baniOverlayState);
    categoriesDOM.push(
      <div key={`control-${scIndex}`} className={`controls-container`} id={`settings-${subCat}`}>
        {category.subCatObjs[subCat].title && (
          <div className="subcategory-title">
            <span>{i18n.t(`BANI_OVERLAY.${partTitle(category.subCatObjs[subCat].title)}`)}</span>
            {toggle && (
              <OverlaySetting
                settingObj={{ ...sidebar.settings[toggle], controlId: toggle }}
                stateVar={convertToCamelCase(toggle)}
                stateFunction={`set${convertToCamelCase(toggle, true)}`}
              />
            )}
          </div>
        )}
        {isOn && <SettingsFactory subCategory={category.subCatObjs[subCat]} />}
      </div>,
    );
  });

  return categoriesDOM;
};

SettingsFactory.prototypes = {
  subCategory: PropTypes.object,
};

OverlayCategories.propTypes = {
  category: PropTypes.object,
};

export default OverlayCategories;
