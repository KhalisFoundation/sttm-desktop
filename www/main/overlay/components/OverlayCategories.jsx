import React from 'react';
import PropTypes from 'prop-types';
import { useStoreState } from 'easy-peasy';

import OverlaySetting from './OverlaySetting';
import { convertToCamelCase } from '../../common/utils';
import { i18n } from '../../common/i18n';

const SettingsFactory = ({ subCategory }) => {
  const settingsDOM = [];
  const baniOverlayState = useStoreState((state) => state.baniOverlay);
  const showFitTextOptions = ['top', 'bottom'].includes(baniOverlayState.layout);

  Object.keys(subCategory.settingObjs).forEach((settingKey, settingIndex) => {
    // Top/bottom-only switches (the other layouts place transliteration by themselves).
    if (['fit-text-switch', 'show-transliteration'].includes(settingKey) && !showFitTextOptions) {
      return;
    }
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
  Object.keys(category.subCatObjs).forEach((subCat, scIndex) => {
    categoriesDOM.push(
      <div key={`control-${scIndex}`} className={`controls-container`} id={`settings-${subCat}`}>
        {category.subCatObjs[subCat].title && (
          <p className="subcategory-title">
            {i18n.t(`BANI_OVERLAY.${category.subCatObjs[subCat].title}`)}
          </p>
        )}
        <SettingsFactory subCategory={category.subCatObjs[subCat]} />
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
