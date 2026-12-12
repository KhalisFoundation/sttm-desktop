// The phone as the microphone, on the Voice Autopilot start screen.
//
// Where there is no mixer to plug in (many Gurdwara Sahibs, and programs at home), a phone near the
// Raagi or a speaker hears far better than the computer's own microphone. It is one more choice in
// the microphone picker and a Phone button beside it. While the phone is chosen and not connected,
// the QR code to scan takes the Start button's place (PhoneScan), so the screen grows by nothing;
// once connected the Start button is back and one line under the picker shows the phone is heard.
// Works with any phone and on Windows and Mac (phoneLink.js).
//
// On a Mac, an iPhone on the same Apple Account is also in the picker by itself; picked there, it
// gets a short note on where to place it instead of the microphone reminder.
import React, { useEffect, useRef, useState } from 'react';
import PropTypes from 'prop-types';
import qrCode from 'qrcode';
import { i18n } from '../../../common/i18n';
import { LevelMeter } from '../../../common/mic-check';

const phoneLink = require('./phoneLink');
const { chosenAsPhone, subscribe } = require('./micReminder');

const t = (key) => i18n.t(`VOICE_FOLLOW.${key}`);
const WAIT_TEXT = {
  starting: 'PHONE_MIC_STARTING',
  offline: 'PHONE_MIC_OFFLINE',
};

const useRedrawOn = (sub) => {
  const [, redraw] = useState(0);
  useEffect(() => sub(() => redraw((n) => n + 1)), [sub]);
};

const PhoneLevel = () => {
  const [level, setLevel] = useState(0);
  const [heard, setHeard] = useState(null);
  useEffect(() => {
    const opened = Date.now();
    let lastSound = 0;
    const timer = setInterval(() => {
      const now = Date.now();
      const value = phoneLink.level();
      setLevel(value);
      if (value > 1 / 6) lastSound = now; // louder than -50 dB, as in the microphone check
      if (now - opened > 2000) setHeard(now - lastSound < 3000);
    }, 100);
    return () => clearInterval(timer);
  }, []);
  return <LevelMeter level={level} heard={heard} />;
};

// The code to scan, in the Start button's place while the phone is chosen and not connected yet.
export const PhoneScan = () => {
  useRedrawOn(phoneLink.subscribe);
  const canvasRef = useRef(null);
  const { status, url } = phoneLink.state;
  const showCode = status === 'waiting' && !!url;
  useEffect(() => {
    if (showCode && canvasRef.current) {
      qrCode.toCanvas(canvasRef.current, url, { width: 112, margin: 1 }, () => {});
    }
  }, [showCode, url]);
  return (
    <>
      {showCode ? (
        <canvas ref={canvasRef} className="vf-phone-qr" aria-label={url} />
      ) : (
        <div className="vf-phone-qr is-empty" aria-hidden="true">
          <i className={`fa ${status === 'offline' ? 'fa-wifi' : 'fa-circle-o-notch fa-spin'}`} />
        </div>
      )}
      <div className="vf-ap-start-text">
        <div className="vf-ap-start-title">{t('PHONE_MIC_SCAN')}</div>
        <div className="vf-ap-start-desc" aria-live="polite">
          {t(
            status === 'waiting'
              ? 'PHONE_MIC_SCAN_DESC'
              : WAIT_TEXT[status] || 'PHONE_MIC_STARTING',
          )}
        </div>
      </div>
    </>
  );
};

// One line under the picker once the phone is connected: it is heard, and how loud.
const PhoneOn = () => (
  <>
    <div className="vf-phone-on">
      <span className="vf-phone-status">
        <i className="fa fa-check-circle" aria-hidden="true" /> {t('PHONE_MIC_CONNECTED')}
      </span>
      <PhoneLevel />
    </div>
    {/* The phone is the backup: the mixer stays the one to aim for. */}
    <div className="vf-phone-note">{t('PHONE_MIC_BACKUP')}</div>
  </>
);

// chosen: "Phone (scan a code)" is the chosen microphone. shownLabel: the name of the system input
// the picker shows (empty for the phone choice).
const PhoneMic = ({ chosen, shownLabel }) => {
  useRedrawOn(subscribe);
  useRedrawOn(phoneLink.subscribe);
  if (chosen) return phoneLink.connected() ? <PhoneOn /> : null;
  if (chosenAsPhone(shownLabel)) {
    return (
      <div className="vf-phone-note">
        <i className="fa fa-mobile" aria-hidden="true" /> {t('PHONE_MIC_NOTE')}
      </div>
    );
  }
  return null;
};

PhoneMic.propTypes = {
  chosen: PropTypes.bool,
  shownLabel: PropTypes.string,
};

export default PhoneMic;
