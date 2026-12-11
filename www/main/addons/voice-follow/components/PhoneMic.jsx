// "Use an iPhone as the microphone" on the Voice Autopilot start screen.
//
// Where there is no mixer to plug in (many Gurdwara Sahibs, and programs at home), an iPhone near
// the Raagi or a speaker hears far better than the computer's own microphone. On a Mac it needs no
// cable or app: an iPhone on the same Apple Account shows up as an input by itself (Continuity).
// Few sevadaars know, so this is one link under the microphone picker: the steps, the iPhone as soon
// as the Mac sees it (with a live level, so it is known to work), and one button to use it.
//
// A phone picked here is picked on purpose: it gets no microphone reminder (micReminder 'phone'),
// only a short note on where to place it.
import React, { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import PropTypes from 'prop-types';
import { i18n } from '../../../common/i18n';
import { LevelMeter, useInputLevel } from '../../../common/mic-check';

const { shell } = require('electron');
const { choose, chosenAsPhone, subscribe } = require('./micReminder');
const { phoneInputs, namesHidden } = require('./phoneInputs');
const { WHATSAPP_URL } = require('./guideLinks');

const t = (key) => i18n.t(`VOICE_FOLLOW.${key}`);
const IS_MAC = typeof process !== 'undefined' && process.platform === 'darwin';
const STEPS = ['PHONE_MIC_STEP_1', 'PHONE_MIC_STEP_2', 'PHONE_MIC_STEP_3', 'PHONE_MIC_STEP_4'];

// The inputs the system lists now. Read again when a device comes or goes, and every 2 s while
// `watch` is on (the panel is open): an iPhone coming near does not always announce itself.
const useInputs = (watch) => {
  const [devices, setDevices] = useState([]);
  useEffect(() => {
    const md = navigator.mediaDevices;
    if (!md || !md.enumerateDevices) return undefined;
    let live = true;
    const refresh = () =>
      md
        .enumerateDevices()
        .then((list) => live && setDevices(list))
        .catch(() => {});
    refresh();
    if (md.addEventListener) md.addEventListener('devicechange', refresh);
    const timer = watch ? setInterval(refresh, 2000) : null;
    return () => {
      live = false;
      if (md.removeEventListener) md.removeEventListener('devicechange', refresh);
      if (timer) clearInterval(timer);
    };
  }, [watch]);
  return devices;
};

const PhoneRow = ({ device, inUse, onUse }) => {
  const { level, heard } = useInputLevel(device.deviceId, true);
  return (
    <div className="vf-phone-row">
      <i className="fa fa-mobile" aria-hidden="true" />
      <span className="vf-phone-name">{device.label}</span>
      <LevelMeter level={level} heard={heard} />
      {inUse ? (
        <span className="vf-phone-used">
          <i className="fa fa-check" aria-hidden="true" /> {t('PHONE_MIC_IN_USE')}
        </span>
      ) : (
        <button type="button" className="vf-phone-use" onClick={() => onUse(device)}>
          {t('PHONE_MIC_USE')}
        </button>
      )}
    </div>
  );
};

PhoneRow.propTypes = {
  device: PropTypes.shape({ deviceId: PropTypes.string, label: PropTypes.string }).isRequired,
  inUse: PropTypes.bool,
  onUse: PropTypes.func.isRequired,
};

const PhonePanel = ({ shownId, onUse, onClose }) => {
  const cardRef = useRef(null);
  const devices = useInputs(true);
  const phones = phoneInputs(devices);
  const hidden = namesHidden(devices);
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  // The panel takes the keyboard: Esc closes it, and no key reaches the slides behind it.
  useEffect(() => {
    const onKey = (e) => {
      e.stopPropagation();
      if (e.key === 'Escape') closeRef.current();
    };
    const opener = document.activeElement;
    document.addEventListener('keydown', onKey, true);
    if (cardRef.current) cardRef.current.focus();
    return () => {
      document.removeEventListener('keydown', onKey, true);
      if (opener && opener.isConnected && opener.focus) opener.focus();
    };
  }, []);
  const used = phones.some((d) => d.deviceId === shownId);
  return createPortal(
    <div className="vf-sound-panel" role="presentation" onClick={onClose}>
      <div
        className="vf-sound-card vf-phone-card"
        ref={cardRef}
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-labelledby="vf-phone-title"
        onClick={(e) => e.stopPropagation()}
      >
        <button
          type="button"
          className="vf-sound-close"
          onClick={onClose}
          aria-label={t('MIC_ADVICE_CLOSE')}
          title={t('MIC_ADVICE_CLOSE')}
        >
          <i className="fa fa-times" aria-hidden="true" />
        </button>
        <h2 id="vf-phone-title">{t('PHONE_MIC_TITLE')}</h2>
        <p>{t('PHONE_MIC_DESC')}</p>
        <ol className="vf-phone-steps">
          {STEPS.map((key) => (
            <li key={key}>{t(key)}</li>
          ))}
        </ol>
        <div className="vf-phone-found" aria-live="polite">
          {phones.map((d) => (
            <PhoneRow key={d.deviceId} device={d} inUse={d.deviceId === shownId} onUse={onUse} />
          ))}
          {phones.length === 0 && (
            <div className="vf-phone-looking">
              <i className="fa fa-circle-o-notch fa-spin" aria-hidden="true" />{' '}
              {t(hidden ? 'PHONE_MIC_ALLOW' : 'PHONE_MIC_LOOKING')}
            </div>
          )}
        </div>
        {used && <p className="vf-phone-place">{t('PHONE_MIC_PLACE')}</p>}
        <div className="vf-phone-foot">
          <span>
            {t('PHONE_MIC_NEEDS')}{' '}
            <button
              type="button"
              className="vf-hw-link vf-help-wa"
              onClick={() => shell.openExternal(WHATSAPP_URL)}
            >
              <i className="fa fa-whatsapp" aria-hidden="true" /> {t('MIC_ADVICE_ASK')}
            </button>
          </span>
          {used && (
            <button type="button" className="vf-phone-use" onClick={onClose}>
              {t('PHONE_MIC_DONE')}
            </button>
          )}
        </div>
      </div>
    </div>,
    document.body,
  );
};

PhonePanel.propTypes = {
  shownId: PropTypes.string,
  onUse: PropTypes.func.isRequired,
  onClose: PropTypes.func.isRequired,
};

// shownId / shownLabel: the microphone the picker shows. onChoose(deviceId): pick another one.
const PhoneMic = ({ shownId, shownLabel, onChoose }) => {
  const [open, setOpen] = useState(false);
  const [, redraw] = useState(0);
  useEffect(() => subscribe(() => redraw((n) => n + 1)), []);
  const devices = useInputs(false);
  // Offered on a Mac, and anywhere a phone input is already there.
  if (!shell || (!IS_MAC && phoneInputs(devices).length === 0)) return null;
  const use = (device) => {
    choose(device.label, 'phone');
    onChoose(device.deviceId);
    // The start screen reads its microphone list again, so the picker shows the iPhone at once.
    try {
      navigator.mediaDevices.dispatchEvent(new Event('devicechange'));
    } catch (e) {
      /* the list refreshes on the next real change */
    }
  };
  const onPurpose = chosenAsPhone(shownLabel);
  return (
    <div className="vf-phone-mic">
      {onPurpose ? (
        <span className="vf-phone-note">
          <i className="fa fa-mobile" aria-hidden="true" /> {t('PHONE_MIC_NOTE')}
        </span>
      ) : (
        <button type="button" className="vf-hw-link" onClick={() => setOpen(true)}>
          <i className="fa fa-mobile" aria-hidden="true" /> {t('PHONE_MIC_LINK')}
        </button>
      )}
      {open && <PhonePanel shownId={shownId} onUse={use} onClose={() => setOpen(false)} />}
    </div>
  );
};

PhoneMic.propTypes = {
  shownId: PropTypes.string,
  shownLabel: PropTypes.string,
  onChoose: PropTypes.func.isRequired,
};

export default PhoneMic;
