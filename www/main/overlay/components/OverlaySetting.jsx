import React from 'react';
import PropTypes from 'prop-types';
import { useStoreState, useStoreActions } from 'easy-peasy';
import LayoutSelector from './LayoutSelector';
import { getDefaultSettings } from '../../common/store/user-settings/get-saved-overlay-settings';
import { convertToCamelCase } from '../../common/utils';
import { Switch } from '../../common/sttm-ui';
import { i18n } from '../../common/i18n';
import { track, trackDebounced } from '../../common/analytics';

const { overlayValue } = require('../../../obs/overlay-parts');

const OverlaySetting = ({ settingObj, stateVar, stateFunction }) => {
  const { title, type } = settingObj;
  const baniOverlayState = useStoreState((state) => state.baniOverlay);
  const baniOverlayActions = useStoreActions((state) => state.baniOverlay);
  // What the overlay uses now, also for a setting nobody has changed yet.
  const currentSetting = overlayValue(stateVar, baniOverlayState);

  const handleInputChange = (event) => {
    const value = event.target ? event.target.value : event;
    baniOverlayActions[stateFunction](value);
    trackDebounced(`overlay-${stateVar}`, 'overlay', 'overlay-setting', stateVar, value);
  };

  const handleSizeIcon = (event) => {
    const { max, min, step } = settingObj;
    const value = event.currentTarget.dataset.value || Number(event.currentTarget.value);
    let updatedValue = value;
    if (value === 'plus') updatedValue = currentSetting + step;
    if (value === 'minus') updatedValue = currentSetting - step;
    // Steps like 0.1 do not add up exactly.
    updatedValue = Number(Math.min(max, Math.max(min, updatedValue)).toFixed(2));
    if (updatedValue === currentSetting) {
      // Typed past the limit it is already at: the box goes back to the size in use.
      // eslint-disable-next-line no-param-reassign
      if (event.type !== 'click') event.currentTarget.value = currentSetting;
      return;
    }

    trackDebounced(`overlay-${stateVar}`, 'overlay', 'overlay-setting', stateVar, updatedValue);
    baniOverlayActions[stateFunction](updatedValue);

    if (settingObj?.disableOnChange?.length > 0) {
      settingObj.disableOnChange.forEach((disableSetting) => {
        const disabledSetting = convertToCamelCase(disableSetting);
        const setDisabledSetting = `set${convertToCamelCase(disableSetting, true)}`;
        if (baniOverlayState[disabledSetting] !== false) {
          baniOverlayActions[setDisabledSetting](false);
        }
      });
    }
  };

  const handleToggleChange = () => {
    track('overlay', 'overlay-setting', stateVar, stateVar === 'reset' ? 'reset' : !currentSetting);
    if (stateVar === 'reset') {
      const defaultSettings = getDefaultSettings();
      Object.keys(baniOverlayState).forEach((state) => {
        if (baniOverlayState[state] !== defaultSettings[state]) {
          baniOverlayActions[`set${convertToCamelCase(state, true)}`](defaultSettings[state]);
        }
      });
    } else {
      baniOverlayActions[stateFunction](!currentSetting);
    }
  };

  const handleLayoutChange = (event) => {
    const currentLayout = baniOverlayState[stateVar];
    const newLayout = event.currentTarget.dataset.layout;
    if (newLayout !== currentLayout) {
      track('overlay', 'overlay-layout', newLayout);
      baniOverlayActions[stateFunction](newLayout);
    }
  };

  const handleFormatIcon = (event) => {
    const clickedEvent = event.currentTarget ? event.currentTarget.dataset.value : event;
    const currentFormat = { ...baniOverlayState[stateVar] };
    currentFormat[clickedEvent] = !currentFormat[clickedEvent];
    track('overlay', 'overlay-setting', `${stateVar}-${clickedEvent}`, currentFormat[clickedEvent]);
    baniOverlayActions[stateFunction](currentFormat);
  };

  const settingDOM = [];

  if (title) {
    settingDOM.push(<span>{i18n.t(`BANI_OVERLAY.${title}`)}</span>);
  }

  switch (type) {
    case 'dropdown':
      settingDOM.push(
        <select onChange={handleInputChange} value={currentSetting}>
          {Object.keys(settingObj.options).map((op, opIndex) => (
            <option key={`control-dropdown-options-${opIndex}`} value={op}>
              {settingObj.options[op]}
            </option>
          ))}
        </select>,
      );
      break;
    case 'color-input':
      settingDOM.push(
        <input
          type="color"
          className={`control-color-input-${title}`}
          onChange={handleInputChange}
          value={currentSetting}
        />,
      );
      break;
    case 'size-icon':
      settingDOM.push(
        <span className={`size-icon-container`}>
          <div className="size-icon icon-left" data-value="plus" onClick={handleSizeIcon}>
            <i className="fa fa-plus"></i>
          </div>
          <input
            // Typed sizes are taken on Enter or when leaving the box; the key shows a new value.
            key={currentSetting}
            type="number"
            className="size-value disable-kb-shortcuts"
            min={settingObj.min}
            max={settingObj.max}
            step={settingObj.step}
            defaultValue={currentSetting}
            onBlur={(event) => {
              const input = event.currentTarget;
              if (input.value === '') input.value = currentSetting;
              else handleSizeIcon(event);
            }}
            onKeyDown={(event) => event.key === 'Enter' && event.currentTarget.blur()}
          />
          <div className="size-icon icon-right" data-value="minus" onClick={handleSizeIcon}>
            <i className="fa fa-minus"></i>
          </div>
        </span>,
      );
      break;
    case 'text-format-icon':
      settingDOM.push(
        <span className={`text-icon-container`}>
          <div
            className={`text-icon icon-bold ${baniOverlayState[stateVar].bold && 'active'}`}
            data-value="bold"
            onClick={handleFormatIcon}
          >
            <i className="fa fa-bold"></i>
          </div>
          <div
            className={`text-icon icon-italic ${baniOverlayState[stateVar].italic && 'active'}`}
            data-value="italic"
            onClick={handleFormatIcon}
          >
            <i className="fa fa-italic"></i>
          </div>
        </span>,
      );
      break;
    case 'icon-toggle':
      settingDOM.push(
        <div className="size-icon-container" onClick={handleToggleChange}>
          <span
            className="icon-toggle"
            title={settingObj.tooltip}
            style={{
              backgroundImage: `url('assets/img/icons/${settingObj.icon}')`,
            }}
          ></span>
        </div>,
      );
      break;
    case 'switch':
      settingDOM.push(
        <Switch
          controlId={`${settingObj.controlId || title}-switch`}
          className={`control-item-switch`}
          value={currentSetting}
          onToggle={handleToggleChange}
        />,
      );
      break;
    case 'custom':
      if (settingObj.key === 'LayoutSelector') {
        settingDOM.push(<LayoutSelector changeLayout={handleLayoutChange} />);
      }
      break;
    default:
      return null;
  }
  return settingDOM;
};

OverlaySetting.propTypes = {
  settingObj: PropTypes.object,
  stateVar: PropTypes.string,
  stateFunction: PropTypes.string,
};

export default OverlaySetting;
