import React from 'react';
import PropTypes from 'prop-types';
import { useStoreState, useStoreActions } from 'easy-peasy';

import { Switch, Checkbox } from '../../common/sttm-ui';
import { convertToCamelCase } from '../../common/utils';
import { settings } from '../../../configs/user-settings.json';
import { i18n } from '../../common/i18n';
import { BASE_BANI_OPTIONS } from '../../banidb/constants';
import { track, trackDebounced } from '../../common/analytics';

const remote = require('@electron/remote');

const Setting = ({ settingObj, stateVar, stateFunction }) => {
  const { title, type, min, max, step, options } = settingObj;
  const userSettings = useStoreState((state) => state.userSettings);
  const userSettingsActions = useStoreActions((state) => state.userSettings);
  const { containerPadding } = useStoreState((state) => state.viewerSettings);

  // Turning "Collect statistics" off must not itself send an event.
  const isStatisticsOff = (value) => stateVar === 'statistics' && !value;

  const handleInputChange = (event) => {
    const value = event.target ? event.target.value : event;
    const { disableSetting } = settingObj;
    userSettingsActions[stateFunction](value);
    if (value && disableSetting) {
      if (userSettings[convertToCamelCase(disableSetting)] !== false) {
        userSettingsActions[`set${convertToCamelCase(disableSetting, true)}`](false);
      }
    }
    // Sliders change many times while dragged, so only the final value is sent.
    if (!isStatisticsOff(value)) {
      trackDebounced(`setting-${stateVar}`, 'setting', stateVar, value);
    }
  };

  const handleCheckboxChange = (event) => {
    const value = event.target.checked;
    userSettingsActions[stateFunction](value);
    if (!isStatisticsOff(value)) {
      track('setting', stateVar, value);
    }
  };

  let settingDOM;

  const dropdownLabel = (option) => {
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

  const handleResetToDefaults = () => {
    const { resetSettings } = settingObj;
    if (resetSettings) {
      resetSettings.forEach((settingKey) => {
        const value = settings[settingKey].initialValue;
        if (userSettings[convertToCamelCase(settingKey)] !== value) {
          userSettingsActions[`set${convertToCamelCase(settingKey, true)}`](value);
        }
      });
    }
  };

  const handleResetPadding = () => {
    const defaultPadding = {
      left: 48,
      top: 20,
      right: 0,
      bottom: 0,
    };
    Object.keys(containerPadding).forEach((key) => {
      if (containerPadding[key] !== defaultPadding[key]) {
        const payload = { type: key, value: defaultPadding[key] };
        global.platform.ipc.send(
          'update-global-setting',
          JSON.stringify({
            actionName: 'setPadding',
            payload,
            settingType: 'viewerSettings',
          }),
        );
      }
    });
  };

  const handleReset = (inputAction) => {
    if (['RESET_FONT_SIZES', 'RESET_TELEPROMPTER'].includes(inputAction)) {
      handleResetToDefaults();
    } else if (inputAction === 'RESET_PADDING') {
      handleResetPadding();
    }
    track('setting', inputAction, 'default');
  };

  switch (type) {
    case 'port': {
      const activePort = remote.getGlobal('overlayPort');
      settingDOM = (
        <>
          <input
            type="number"
            min={1024}
            max={65535}
            step={1}
            aria-label={i18n.t(`SETTINGS.${title}`)}
            placeholder={
              activePort ? String(activePort) : i18n.t('SETTINGS.OVERLAY_PORT_AUTOMATIC')
            }
            defaultValue={userSettings[stateVar]}
            onBlur={(event) => {
              const input = event.currentTarget;
              if (!input.reportValidity()) {
                input.value = userSettings[stateVar];
                return;
              }
              const port = input.value === '' ? '' : String(input.valueAsNumber);
              input.value = port;
              if (port !== userSettings[stateVar]) userSettingsActions[stateFunction](port);
            }}
            onKeyDown={(event) => {
              if (event.key === 'Enter') {
                event.preventDefault();
                event.currentTarget.blur();
              }
            }}
          />
          {activePort && userSettings[stateVar] && (
            <span>{i18n.t('SETTINGS.OVERLAY_PORT_ACTIVE', { port: activePort })}</span>
          )}
        </>
      );
      break;
    }
    case 'range':
      settingDOM = (
        <>
          <p className="range-value">{userSettings[stateVar]}</p>
          <input
            type="range"
            data-value={userSettings[stateVar]}
            value={userSettings[stateVar]}
            min={min}
            max={max}
            step={step}
            onChange={handleInputChange}
          ></input>
        </>
      );
      break;
    case 'color':
      settingDOM = (
        <input
          type="color"
          aria-label={i18n.t(`SETTINGS.${title}`)}
          value={userSettings[stateVar]}
          onChange={handleInputChange}
        />
      );
      break;
    case 'dropdown':
      settingDOM = (
        <select value={userSettings[stateVar]} onChange={handleInputChange}>
          {Object.keys(options).map((op, opIndex) => (
            <option key={`control-dropdown-options-${opIndex}`} value={op}>
              {i18n.t(`SETTINGS.${options[op]}`)}
            </option>
          ))}
        </select>
      );
      break;
    case 'switch':
      settingDOM = (
        <Switch
          // Not from the title, which two settings can share: a click would then change the first one.
          controlId={`${stateVar}-switch`}
          className={`control-item-switch-${title}`}
          value={userSettings[stateVar]}
          onToggle={handleInputChange}
          disabled={userSettings[convertToCamelCase(settingObj.disableWhen)]}
        />
      );
      break;
    case 'checkbox':
      settingDOM = (
        <Checkbox
          id={`${title}-checkbox`}
          name={`control-item-checkbox-${title}`}
          handler={handleCheckboxChange}
          checked={userSettings[stateVar]}
        />
      );
      break;
    case 'bani-options-dropdown':
      settingDOM = (
        <>
          <select
            value={userSettings[stateVar]}
            onChange={handleInputChange}
            style={{ marginRight: '8px' }}
          >
            {BASE_BANI_OPTIONS.map((optionObj, optionIndex) => (
              <optgroup key={`option-${optionIndex}`} label={dropdownLabel(optionObj.label)}>
                {optionObj.options.map((optionName, nameIndex) => (
                  <option key={`option-name-${nameIndex}`} value={optionName.id}>
                    {optionName.text}
                  </option>
                ))}
              </optgroup>
            ))}
          </select>
          <span>{dropdownLabel(userSettings[stateVar])}</span>
        </>
      );
      break;
    case 'reset-button':
      settingDOM = (
        <button
          onClick={() => {
            handleReset(title);
          }}
          className="icon-reset"
        >
          <img src="assets/img/icons/reset-transparent.svg" alt="" />
          <span>{i18n.t(`SETTINGS.${title}`)}</span>
        </button>
      );
      break;
    default:
      return null;
  }

  return settingDOM;
};

Setting.propTypes = {
  settingObj: PropTypes.object,
  stateVar: PropTypes.string,
  stateFunction: PropTypes.string,
};

export default Setting;
