import React, { useEffect, useRef, useState } from 'react';
import PropTypes from 'prop-types';
import { useStoreState, useStoreActions } from 'easy-peasy';
import { i18n } from '../../../common/i18n';
import { classNames } from '../../../common/utils';

const { ipcRenderer } = require('electron');
const speechChoice = require('../engine/model-choice');
const speechModel = require('../engine/speech-model');
const { PAUSE_PICKS, PAUSE_NEVER, pausePick } = require('./pauseSlide');
const { settings } = require('../../../../configs/user-settings.json');

// Voice Autopilot's own options, behind a gear on the Autopilot tab, so they no longer sit in the
// main Settings list. Each control writes the same user setting as before, so every reaction to it
// (the network API) is unchanged. Diwan recording stays in main Settings: it runs
// even when Autopilot is off, and the recording chip links to it there.
const Chip = ({ id, label, tip, on, onChange }) => (
  <button
    type="button"
    id={id}
    role="switch"
    aria-checked={!!on}
    title={tip}
    className={classNames('vf-chip', on && 'vf-chip-on')}
    onClick={() => onChange(!on)}
  >
    {on && <i className="fa fa-check" aria-hidden="true" />}
    {label}
  </button>
);
Chip.propTypes = {
  id: PropTypes.string,
  label: PropTypes.string,
  tip: PropTypes.string,
  on: PropTypes.bool,
  onChange: PropTypes.func,
};

const Row = ({ id, label, tip, on, onChange }) => (
  <div className="vf-menu-row" title={tip}>
    <label htmlFor={id}>{label}</label>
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
Row.propTypes = Chip.propTypes;

// How much sooner than Normal the next pangti goes up at each slider stop: the mean over the 55
// Paath recordings of the follower bench (stops: EARLY_STOPS in engine/follower2).
const PAATH_EARLY_SECONDS = ['0', '0.2', '0.5', '0.6', '0.8', '1.0', '1.3', '1.4', '1.6'];
// The stop the app starts with, until the sangat chooses.
const PAATH_EARLY_DEFAULT = settings['autopilot-paath-early'].initialValue;

// Which speech model hears: this computer's own choice, or the sevadaar's. Both follow the same rules.
const SPEECH_PICKS = ['auto', 'full', 'stream'];
const SpeechModelPick = () => {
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
          {speechChoice.pickFailed()
            ? t('SPEECH_FAILED', { name: t(`SPEECH_${now.toUpperCase()}`) })
            : t('SPEECH_CHANGING', { name: t(`SPEECH_${pick.toUpperCase()}`) })}
        </div>
      )}
    </div>
  );
};

const AutopilotSettingsMenu = () => {
  const [open, setOpen] = useState(false);
  const ref = useRef(null);
  const [advancedOpen, setShowAdvanced] = useState(false);
  const {
    autopilotTransliteration,
    autopilotEnglish,
    networkControlApi,
    akhandpatt,
    scrollCenter,
    autopilotPaathEarly,
    autopilotAutoOpen,
    autopilotPauseSlide,
  } = useStoreState((state) => state.userSettings);
  const {
    setAutopilotTransliteration,
    setAutopilotEnglish,
    setNetworkControlApi,
    setAkhandpatt,
    setScrollCenter,
    setAutopilotPaathEarly,
    setAutopilotAutoOpen,
    setAutopilotPauseSlide,
  } = useStoreActions((actions) => actions.userSettings);

  // "Update now": asks the app for the newest version at once. When there is one, STTM downloads
  // it and restarts by itself, with no dialog to wait for. The state is kept here, so it still
  // shows when the menu is closed and opened again during a download.
  const [appInfo, setAppInfo] = useState(null);
  const [update, setUpdate] = useState(null);
  useEffect(() => {
    if (!ipcRenderer || !ipcRenderer.invoke) return undefined;
    let alive = true;
    ipcRenderer
      .invoke('update-now:info')
      .then((info) => alive && setAppInfo(info))
      .catch(() => {});
    const onStatus = (event, status) => setUpdate(status);
    ipcRenderer.on('update-now:status', onStatus);
    return () => {
      alive = false;
      ipcRenderer.removeListener('update-now:status', onStatus);
    };
  }, []);
  const updateBusy = !!update && ['checking', 'downloading', 'installing'].includes(update.state);
  const updateNow = () => {
    if (updateBusy) return;
    setUpdate({ state: 'checking' });
    ipcRenderer.send('update-now:start');
  };

  // The computer opening STTM is the system's own setting: say so when it did not take the change.
  const [autoOpenFailed, setAutoOpenFailed] = useState(false);
  const changeAutoOpen = (on) => {
    setAutopilotAutoOpen(on);
    setAutoOpenFailed(false);
    ipcRenderer
      .invoke('open-at-login', on)
      .then((ok) => setAutoOpenFailed(!ok))
      .catch(() => setAutoOpenFailed(true));
  };

  useEffect(() => {
    if (!open) return undefined;
    const onDown = (e) => {
      if (ref.current && !ref.current.contains(e.target)) setOpen(false);
    };
    const onKey = (e) => {
      if (e.key === 'Escape') setOpen(false);
    };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  // Dot on the gear when an option differs from its default, so its state shows while closed.
  const paathEarly = PAATH_EARLY_SECONDS[Number(autopilotPaathEarly)]
    ? Number(autopilotPaathEarly)
    : PAATH_EARLY_DEFAULT;
  const [speechPick, setSpeechPick] = useState(speechChoice.picked);
  useEffect(() => speechChoice.onChange(() => setSpeechPick(speechChoice.picked())), []);
  const twoModels = !!speechModel.stream(); // nothing to choose in a build with one speech model
  const pause = pausePick(autopilotPauseSlide);
  const changed =
    pause !== 0 ||
    !!autopilotTransliteration ||
    !!autopilotEnglish ||
    !!networkControlApi ||
    !!scrollCenter ||
    !!autopilotAutoOpen ||
    paathEarly !== PAATH_EARLY_DEFAULT ||
    (twoModels && speechPick !== 'auto');
  const t = (k, vars) => i18n.t(`VOICE_FOLLOW.MENU.${k}`, vars);
  const paathEarlyText = paathEarly
    ? t('PAATH_EARLY_SOONER', { seconds: PAATH_EARLY_SECONDS[paathEarly] })
    : t('PAATH_EARLY_NAME_0');
  const showAdvanced = advancedOpen || !!networkControlApi || !!scrollCenter || !!autopilotAutoOpen;

  return (
    <div className="vf-menu" ref={ref}>
      <button
        type="button"
        id="vf-settings-gear"
        className={classNames('vf-gear', open && 'vf-gear-open', changed && 'vf-gear-dot')}
        title={t('TITLE')}
        aria-haspopup="true"
        aria-expanded={open}
        onClick={(e) => {
          e.stopPropagation();
          setOpen(!open);
        }}
      >
        <i className="fa fa-cog" aria-hidden="true" />
      </button>
      {open && (
        <div className="vf-menu-pop" role="dialog" aria-label={t('TITLE')}>
          <div className="vf-menu-section">{t('SHOW')}</div>
          <div className="vf-chips">
            <Chip
              id="vf-opt-translit"
              label={t('TRANSLIT')}
              tip={t('TRANSLIT_TIP')}
              on={!!autopilotTransliteration}
              onChange={setAutopilotTransliteration}
            />
            <Chip
              id="vf-opt-english"
              label={t('ENGLISH')}
              tip={t('ENGLISH_TIP')}
              on={!!autopilotEnglish}
              onChange={setAutopilotEnglish}
            />
          </div>
          <div className="vf-menu-rule" />
          {/* Scroll mode is STTM's Akhand Paath view (the same setting as in Settings): the
              whole Shabad or Bani on the sangat screen, scrolling with the current pangti.
              Autopilot turns it on by itself during an Akhand Paath; a choice made here is
              the sevadaar's own and Autopilot leaves it alone. Not counted for the gear's
              dot, because Autopilot itself changes it. */}
          <Row
            id="vf-opt-scroll-mode"
            label={t('SCROLL_MODE')}
            tip={t('SCROLL_MODE_TIP')}
            on={!!akhandpatt}
            onChange={setAkhandpatt}
          />
          {/* When the next pangti goes up in read Paath: the sangat's own choice. It starts
              at the default in configs/user-settings.json; Normal waits until the pangti is started. */}
          <div className="vf-pick" title={t('PAATH_EARLY_TIP')}>
            <div className="vf-pick-head">
              <label htmlFor="vf-opt-paath-early">{t('PAATH_EARLY')}</label>
              <span className={classNames('vf-pick-value', paathEarly > 0 && 'vf-pick-value-on')}>
                {paathEarlyText}
              </span>
            </div>
            {/* The names sit above the track: Normal, Early in the middle, Earliest. */}
            <div className="vf-slider-stops" aria-hidden="true">
              {[0, 4, 8].map((n) => (
                <button
                  key={n}
                  type="button"
                  tabIndex={-1}
                  id={`vf-opt-paath-early-${n}`}
                  className={classNames('vf-slider-stop', paathEarly === n && 'vf-slider-stop-on')}
                  onClick={() => setAutopilotPaathEarly(n)}
                >
                  {t(`PAATH_EARLY_NAME_${n}`)}
                </button>
              ))}
            </div>
            <input
              type="range"
              id="vf-opt-paath-early"
              aria-describedby="vf-opt-paath-early-note"
              className="vf-slider vf-slider-ticks"
              min="0"
              max="8"
              step="1"
              value={paathEarly}
              aria-valuetext={paathEarlyText}
              style={{ '--vf-fill': `${paathEarly * 12.5}%` }}
              onChange={(e) => setAutopilotPaathEarly(Number(e.target.value))}
            />
            {/* Under each tick (every second stop): how much sooner than Normal, on average. */}
            <div className="vf-slider-times" aria-hidden="true">
              {[0, 2, 4, 6, 8].map((n) => (
                <button
                  key={n}
                  type="button"
                  tabIndex={-1}
                  className={classNames('vf-slider-stop', paathEarly === n && 'vf-slider-stop-on')}
                  style={{ '--vf-at': n / 8 }}
                  onClick={() => setAutopilotPaathEarly(n)}
                >
                  {t('PAATH_EARLY_TICK', { seconds: PAATH_EARLY_SECONDS[n] })}
                </button>
              ))}
            </div>
            <div className="vf-pick-note" id="vf-opt-paath-early-note">
              {t('PAATH_EARLY_NOTE')}
            </div>
          </div>
          {/* In a pause between pangtis, in Simran or in Katha: when the Waheguru slide covers the
              last pangti. Ardas always has it. */}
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
                    aria-checked={pause === n}
                    title={t(`PAUSE_${name}_TIP`)}
                    className={classNames('vf-chip', pause === n && 'vf-chip-on')}
                    onClick={() => setAutopilotPauseSlide(n)}
                  >
                    {t(`PAUSE_${name}`)}
                  </button>
                );
              })}
            </div>
          </div>
          {twoModels && (
            <>
              <div className="vf-menu-rule" />
              <SpeechModelPick />
            </>
          )}
          <div className="vf-menu-rule" />
          {/* Advanced: folded away unless opened, or already on. */}
          <button
            type="button"
            id="vf-advanced-toggle"
            className="vf-advanced-toggle"
            aria-expanded={showAdvanced}
            onClick={() => setShowAdvanced(!showAdvanced)}
          >
            <i className={`fa fa-angle-${showAdvanced ? 'down' : 'right'}`} aria-hidden="true" />
            {t('ADVANCED')}
          </button>
          {showAdvanced && (
            <>
              <Row
                id="vf-opt-scroll-center"
                label={t('SCROLL_CENTER')}
                tip={t('SCROLL_CENTER_TIP')}
                on={!!scrollCenter}
                onChange={setScrollCenter}
              />
              <Row
                id="vf-opt-auto-open"
                label={t('AUTO_OPEN')}
                tip={t('AUTO_OPEN_TIP')}
                on={!!autopilotAutoOpen}
                onChange={changeAutoOpen}
              />
              {autoOpenFailed && (
                <div className="vf-update-msg" role="status">
                  {t('AUTO_OPEN_FAILED')}
                </div>
              )}
              <Row
                id="vf-opt-network"
                label={t('NETWORK')}
                tip={t('NETWORK_TIP')}
                on={!!networkControlApi}
                onChange={setNetworkControlApi}
              />
            </>
          )}
          {appInfo && (
            <>
              <div className="vf-menu-rule" />
              <div className="vf-menu-row vf-update-row" title={t('UPDATE_TIP')}>
                <span className="vf-update-ver">
                  {i18n.t('VOICE_FOLLOW.MENU.UPDATE_VERSION', { version: appInfo.version })}
                </span>
                <button
                  type="button"
                  id="vf-update-now"
                  className="vf-update-btn"
                  disabled={updateBusy}
                  onClick={updateNow}
                >
                  {t('UPDATE_NOW')}
                </button>
              </div>
              {update && (
                <div className="vf-update-msg" id="vf-update-msg" role="status">
                  {i18n.t(`VOICE_FOLLOW.MENU.UPDATE_${update.state.toUpperCase()}`, {
                    percent: update.percent || 0,
                  })}
                </div>
              )}
            </>
          )}
        </div>
      )}
    </div>
  );
};

export default AutopilotSettingsMenu;
