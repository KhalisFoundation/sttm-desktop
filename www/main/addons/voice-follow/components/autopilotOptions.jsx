// Khalis Autopilot's own options, shared by the gear menu while it listens (AutopilotSettingsMenu.jsx)
// and by the settings beside the start screen while it does not (AutopilotSettingsPanel.jsx).
import React, { useEffect, useState } from 'react';
import PropTypes from 'prop-types';
import { useStoreState, useStoreActions } from 'easy-peasy';
import { i18n } from '../../../common/i18n';
import { classNames } from '../../../common/utils';
import { RESULTS_TRANSLIT, resultsTranslitChoice } from '../../../common/utils/results-translit';

const speechChoice = require('../engine/model-choice');
const speechModel = require('../engine/speech-model');
const { PAUSE_PICKS, PAUSE_NEVER, pausePick } = require('./pauseSlide');
const { settings } = require('../../../../configs/user-settings.json');

const Row = ({ id, label, note, tip, on, onChange }) => (
  <div className="vf-menu-row" title={tip}>
    <label htmlFor={id}>
      {label}
      {note && <span className="vf-ap-side-note">{note}</span>}
    </label>
    <button
      type="button"
      id={id}
      role="switch"
      aria-checked={!!on}
      className={classNames('vf-sw', on && 'vf-sw-on')}
      onClick={() => onChange(!on)}
    />
  </div>
);
Row.propTypes = {
  id: PropTypes.string,
  label: PropTypes.string,
  note: PropTypes.string,
  tip: PropTypes.string,
  on: PropTypes.bool,
  onChange: PropTypes.func,
};

// How much sooner than Off the next pangti goes up at each slider stop: the mean over the 55
// Paath recordings of the follower bench (stops: EARLY_STOPS in engine/follower2).
const PAATH_EARLY_SECONDS = ['0', '0.2', '0.5', '0.6', '0.8', '1.0', '1.3', '1.4', '1.6'];
// The stop the app starts with, until the sangat chooses.
const PAATH_EARLY_DEFAULT = settings['autopilot-paath-early'].initialValue;

// Which speech model hears: this computer's own choice, or the sevadaar's. Both follow the same rules.
const SPEECH_PICKS = ['auto', 'full', 'stream'];
export const SpeechModelPick = () => {
  const [, redraw] = useState(0);
  useEffect(() => speechChoice.onChange(() => redraw((n) => n + 1)), []);
  const t = (k, vars) => i18n.t(`VOICE_FOLLOW.MENU.${k}`, vars);
  const pick = speechChoice.picked();
  const loaded = speechChoice.loaded();
  const now = loaded && (loaded.stream ? 'stream' : 'full');
  const waiting = now && pick !== 'auto' && pick !== now;
  return (
    <div className="vf-pick" title={t('SPEECH_TIP')}>
      <div className="vf-pick-head">
        <span id="vf-opt-speech-label">{t('SPEECH')}</span>
        {now && (
          <span className="vf-pick-value" id="vf-opt-speech-now">
            {t('SPEECH_NOW', { name: t(`SPEECH_${now.toUpperCase()}`) })}
          </span>
        )}
      </div>
      <div className="vf-speech-picks" role="radiogroup" aria-labelledby="vf-opt-speech-label">
        {SPEECH_PICKS.map((p) => (
          <button
            key={p}
            type="button"
            id={`vf-opt-speech-${p}`}
            role="radio"
            aria-checked={pick === p}
            title={t(`SPEECH_${p.toUpperCase()}_TIP`)}
            className={classNames('vf-chip', pick === p && 'vf-chip-on')}
            onClick={() => speechChoice.setPick(p)}
          >
            {t(`SPEECH_${p.toUpperCase()}`)}
          </button>
        ))}
      </div>
      {waiting && (
        <div className="vf-pick-note" role="status">
          {t('SPEECH_WAITING')}
        </div>
      )}
    </div>
  );
};

// The options as they are now, and what changes them.
export const useAutopilotOptions = () => {
  const {
    autopilotTransliteration,
    akhandpatt,
    autopilotPaathEarly,
    autopilotPauseSlide,
    currentWorkspace,
  } = useStoreState((state) => state.userSettings);
  const actions = useStoreActions((all) => all.userSettings);
  const paathEarly = PAATH_EARLY_SECONDS[Number(autopilotPaathEarly)]
    ? Number(autopilotPaathEarly)
    : PAATH_EARLY_DEFAULT;
  return {
    // Single display has little room: the helper texts are tooltips there.
    notesAsTips: currentWorkspace === i18n.t('WORKSPACES.SINGLE_DISPLAY'),
    translit: resultsTranslitChoice(autopilotTransliteration),
    scrollMode: !!akhandpatt,
    paathEarly,
    paathEarlyChanged: paathEarly !== PAATH_EARLY_DEFAULT,
    paathEarlyText: paathEarly
      ? i18n.t('VOICE_FOLLOW.MENU.PAATH_EARLY_SOONER', { seconds: PAATH_EARLY_SECONDS[paathEarly] })
      : i18n.t('VOICE_FOLLOW.MENU.PAATH_EARLY_NAME_0'),
    pause: pausePick(autopilotPauseSlide),
    twoModels: !!speechModel.stream(), // nothing to choose in a build with one speech model
    setTranslit: actions.setAutopilotTransliteration,
    setScrollMode: actions.setAkhandpatt,
    setPaathEarly: actions.setAutopilotPaathEarly,
    setPause: actions.setAutopilotPauseSlide,
  };
};

// An option differs from its default: the gear shows a dot. Scroll mode is not counted, because Autopilot
// itself changes it.
export const useOptionsChanged = (options) => {
  const [speechPick, setSpeechPick] = useState(speechChoice.picked);
  useEffect(() => speechChoice.onChange(() => setSpeechPick(speechChoice.picked())), []);
  return (
    options.translit !== 'none' ||
    options.paathEarlyChanged ||
    options.pause !== 0 ||
    (options.twoModels && speechPick !== 'auto')
  );
};

// The helper text under an option's label, or none where it is the row's tooltip; and that tooltip.
const helper = (options, name) => {
  const note = i18n.t(`VOICE_FOLLOW.MENU.${name}_NOTE`);
  return options.notesAsTips
    ? { note: '', tip: note }
    : { note, tip: i18n.t(`VOICE_FOLLOW.MENU.${name}_TIP`) };
};

// Under the current, next and possible new pangtis, and under Search's results.
export const TranslitPick = ({ options }) => {
  const { note, tip } = helper(options, 'TRANSLIT');
  return (
    <div className="vf-menu-row" title={tip}>
      <label htmlFor="vf-opt-translit">
        {i18n.t('VOICE_FOLLOW.MENU.TRANSLIT')}
        {note && <span className="vf-ap-side-note">{note}</span>}
      </label>
      <span className="vf-ap-source-pick vf-select">
        <select
          id="vf-opt-translit"
          value={options.translit}
          onChange={(e) => options.setTranslit(e.target.value)}
        >
          {RESULTS_TRANSLIT.map((choice) => (
            <option key={choice} value={choice}>
              {i18n.t(`VOICE_FOLLOW.MENU.TRANSLIT_${choice.toUpperCase()}`)}
            </option>
          ))}
        </select>
      </span>
    </div>
  );
};

// Scroll mode is STTM's Akhand Paath view (the same setting as in Settings): the whole Shabad or Bani on
// the sangat screen, scrolling with the current pangti. Autopilot turns it on by itself during an Akhand
// Paath; a choice made here is the sevadaar's own and Autopilot leaves it alone.
export const ScrollModeRow = ({ options }) => (
  <Row
    id="vf-opt-scroll-mode"
    label={i18n.t('SETTINGS.AKHAND_PATH_VIEW')}
    {...helper(options, 'SCROLL_MODE')}
    on={options.scrollMode}
    onChange={options.setScrollMode}
  />
);

// When the next pangti goes up in read Paath: the sangat's own choice. It starts at the default in
// configs/user-settings.json; Off waits until the pangti is started.
export const PaathEarlyPick = ({ options }) => {
  const { paathEarly, paathEarlyText, setPaathEarly } = options;
  const t = (k) => i18n.t(`VOICE_FOLLOW.MENU.${k}`);
  const { note, tip } = helper(options, 'PAATH_EARLY');
  return (
    <div className="vf-pick" title={tip}>
      <div className="vf-pick-head">
        <label htmlFor="vf-opt-paath-early">
          {t('PAATH_EARLY')}
          {note && (
            <span className="vf-ap-side-note" id="vf-opt-paath-early-note">
              {note}
            </span>
          )}
        </label>
        <span className={classNames('vf-pick-value', paathEarly > 0 && 'vf-pick-value-on')}>
          {paathEarlyText}
        </span>
      </div>
      <input
        type="range"
        id="vf-opt-paath-early"
        aria-describedby={note ? 'vf-opt-paath-early-note' : undefined}
        className="vf-slider vf-slider-ticks"
        min="0"
        max="8"
        step="1"
        value={paathEarly}
        aria-valuetext={paathEarlyText}
        style={{ '--vf-fill': `${paathEarly * 12.5}%` }}
        onChange={(e) => setPaathEarly(Number(e.target.value))}
      />
      <div className="vf-slider-stops" aria-hidden="true">
        {[0, 8].map((n) => (
          <button
            key={n}
            type="button"
            tabIndex={-1}
            id={`vf-opt-paath-early-${n}`}
            className={classNames('vf-slider-stop', paathEarly === n && 'vf-slider-stop-on')}
            onClick={() => setPaathEarly(n)}
          >
            {t(`PAATH_EARLY_NAME_${n}`)}
          </button>
        ))}
      </div>
    </div>
  );
};

// In a pause between pangtis, in Simran or in Katha: when the Waheguru slide covers the last pangti.
// Ardas always has it.
export const PauseSlidePick = ({ options }) => {
  const t = (k) => i18n.t(`VOICE_FOLLOW.MENU.${k}`);
  return (
    <div className="vf-pick" title={t('PAUSE_TIP')}>
      <div className="vf-pick-head">
        <span id="vf-opt-pause-label">{t('PAUSE')}</span>
      </div>
      <div className="vf-speech-picks" role="radiogroup" aria-labelledby="vf-opt-pause-label">
        {PAUSE_PICKS.map((n) => {
          const name = n === PAUSE_NEVER ? 'NEVER' : n;
          return (
            <button
              key={name}
              type="button"
              id={`vf-opt-pause-${String(name).toLowerCase()}`}
              role="radio"
              aria-checked={options.pause === n}
              title={t(`PAUSE_${name}_TIP`)}
              className={classNames('vf-chip', options.pause === n && 'vf-chip-on')}
              onClick={() => options.setPause(n)}
            >
              {t(`PAUSE_${name}`)}
            </button>
          );
        })}
      </div>
    </div>
  );
};

const optionsShape = {
  options: PropTypes.shape({
    notesAsTips: PropTypes.bool,
    translit: PropTypes.oneOf(RESULTS_TRANSLIT),
    scrollMode: PropTypes.bool,
    paathEarly: PropTypes.number,
    paathEarlyText: PropTypes.string,
    pause: PropTypes.number,
    setTranslit: PropTypes.func,
    setScrollMode: PropTypes.func,
    setPaathEarly: PropTypes.func,
    setPause: PropTypes.func,
  }).isRequired,
};
TranslitPick.propTypes = optionsShape;
ScrollModeRow.propTypes = optionsShape;
PaathEarlyPick.propTypes = optionsShape;
PauseSlidePick.propTypes = optionsShape;
