// The microphone reminder in the Voice Autopilot start screen (rules: micReminder.js).
//   where="strip": the red strip across the top of the panel
//   where="note" : one quiet line under the microphone picker, after the strip was closed
// Both open the sound setup panel: the "Which one are you?" part of the Sound Guide (what to plug
// in and what to buy), with the three answers that close the strip. The strip's X opens the panel
// too, so nobody closes the reminder without having seen how to connect.
import React, { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import PropTypes from 'prop-types';
import { i18n } from '../../../common/i18n';
import { micKind } from '../../../common/mic-check';

const { shell } = require('electron');
const { adviceFor, choose, reminderKind, subscribe } = require('./micReminder');
const { WHATSAPP_URL, SOUND_GUIDE_PAGE, openGuideAt } = require('./guideLinks');

// One window of the app showing the guide PDF (Chromium's own PDF viewer follows #page=N). It belongs
// to the main window, so it closes with it, and a second click reuses it. Web links in the guide open
// in the browser. If the PDF does not load, the window goes away and the guide opens the usual way.
let guideWindow = null;
const openGuideWindow = async (url) => {
  // eslint-disable-next-line global-require
  const { BrowserWindow, getCurrentWindow } = require('@electron/remote');
  if (!guideWindow || guideWindow.isDestroyed()) {
    guideWindow = new BrowserWindow({
      parent: getCurrentWindow(),
      width: 900,
      height: Math.min(1000, window.screen.availHeight - 40),
      autoHideMenuBar: true,
      webPreferences: { plugins: true },
    });
    const toBrowser = (link) => /^https?:/i.test(link) && shell.openExternal(link);
    guideWindow.webContents.setWindowOpenHandler(({ url: link }) => {
      toBrowser(link);
      return { action: 'deny' };
    });
    guideWindow.webContents.on('will-navigate', (e, link) => {
      if (/^https?:/i.test(link)) {
        e.preventDefault();
        toBrowser(link);
      }
    });
  }
  const win = guideWindow;
  try {
    await win.loadURL(url);
    win.show();
  } catch (e) {
    if (!win.isDestroyed()) win.destroy();
    throw e;
  }
};

const t = (key) => i18n.t(`VOICE_FOLLOW.${key}`);
// Cropped from page 4 of www/assets/docs/voice-autopilot-guide.pdf: crop it again when the guide changes.
const SETUP_IMAGE = 'assets/img/voice-autopilot-sound-setup.png';
// The picture is loaded and decoded ahead of the first click and kept, so the panel never opens
// with an empty space where the picture belongs.
let setupImage = null;
const keepSetupImage = () => {
  if (setupImage) return;
  setupImage = new Image();
  setupImage.src = SETUP_IMAGE;
  if (setupImage.decode) setupImage.decode().catch(() => {});
};

// Height of the strip as last drawn (it is taller when its text wraps): the band that keeps its
// place after it is closed takes the same height, so nothing moves.
let stripHeight = 0;

const TITLE = {
  laptop: 'MIC_ADVICE_LAPTOP',
  webcam: 'MIC_ADVICE_WEBCAM',
  phone: 'MIC_ADVICE_PHONE',
  bluetooth: 'MIC_ADVICE_BLUETOOTH',
};

const SoundSetupPanel = ({ onClose, onChoose }) => {
  const cardRef = useRef(null);
  useEffect(() => {
    // The panel takes the keyboard: Esc closes it, and no other key reaches the slides behind it.
    const onKey = (e) => {
      const card = cardRef.current;
      if (!card) return;
      e.stopPropagation();
      // Tab stays inside the panel; a key aimed at anything behind it does nothing.
      if (e.key === 'Tab') {
        const items = [...card.querySelectorAll('button')];
        const at = items.indexOf(document.activeElement);
        const next = e.shiftKey ? at - 1 : at + 1;
        e.preventDefault();
        items[(next + items.length) % items.length].focus();
        return;
      }
      if (!card.contains(document.activeElement)) {
        e.preventDefault();
        card.focus();
      }
      if (e.key === 'Escape') onClose();
    };
    const opener = document.activeElement;
    document.addEventListener('keydown', onKey, true);
    if (cardRef.current) cardRef.current.focus();
    return () => {
      document.removeEventListener('keydown', onKey, true);
      // back to the button that opened the panel, if it is still on the screen
      if (opener && opener.isConnected && opener.focus) opener.focus();
    };
  }, [onClose]);
  return createPortal(
    <div className="vf-sound-panel" role="presentation" onClick={onClose}>
      <div
        className="vf-sound-card"
        ref={cardRef}
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-labelledby="vf-sound-title"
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
        <h2 id="vf-sound-title">{t('MIC_ADVICE_PANEL_TITLE')}</h2>
        <p>{t('MIC_ADVICE_PANEL_DESC')}</p>
        <img src={SETUP_IMAGE} alt={t('MIC_ADVICE_PANEL_IMAGE')} decoding="sync" loading="eager" />
        <div className="vf-sound-links">
          <button
            type="button"
            className="vf-hw-link vf-help-guide"
            onClick={() => openGuideAt(SOUND_GUIDE_PAGE, openGuideWindow, shell, __dirname)}
          >
            <i className="fa fa-book" aria-hidden="true" /> {t('MIC_ADVICE_FULL_GUIDE')}
          </button>
          {' · '}
          <button
            type="button"
            className="vf-hw-link vf-help-wa"
            onClick={() => shell.openExternal(WHATSAPP_URL)}
          >
            <i className="fa fa-whatsapp" aria-hidden="true" /> {t('MIC_ADVICE_ASK')}
          </button>
        </div>
        <div className="vf-sound-choices">
          <span>{t('MIC_ADVICE_NOT_NOW')}</span>
          <button type="button" onClick={() => onChoose('later')}>
            {t('MIC_ADVICE_LATER')}
          </button>
          <button type="button" onClick={() => onChoose('cant')}>
            {t('MIC_ADVICE_CANT')}
          </button>
          <button type="button" onClick={() => onChoose('mixer')}>
            {t('MIC_ADVICE_IS_MIXER')}
          </button>
        </div>
      </div>
    </div>,
    document.body,
  );
};

SoundSetupPanel.propTypes = {
  onClose: PropTypes.func.isRequired,
  onChoose: PropTypes.func.isRequired,
};

const MicAdvice = ({ label, where }) => {
  const [, redraw] = useState(0);
  // The input the panel was opened for (false when closed): the answer is saved for that input even if
  // the list of microphones changes while the panel is open.
  const [open, setOpen] = useState(false);
  useEffect(() => subscribe(() => redraw((n) => n + 1)), []);
  const kind = reminderKind(micKind(label), label);
  const advice = shell ? adviceFor(kind, label) : 'none';
  const shown = advice === where;
  // Load the picture as soon as the reminder shows, so the panel opens complete on the first click.
  useEffect(() => {
    if (shown) keepSetupImage();
  }, [shown]);

  const panel = open && (
    <SoundSetupPanel
      onClose={() => setOpen(false)}
      onChoose={(choice) => {
        setOpen(false);
        choose(open, choice);
      }}
    />
  );
  const show = () => setOpen(label);

  // An open panel stays open while the list of microphones refreshes underneath it.
  if (advice === 'none') return panel || null;
  // While the strip shows there is no note (and no empty line for it). After the strip is closed,
  // an empty band keeps the strip's place at the top and is as much taller as the note below the
  // picker, so the start screen keeps its place and only the lines under the note move down.
  if (!shown) {
    return where === 'note' ? null : (
      <div
        className="vf-mic-strip is-space"
        aria-hidden="true"
        style={stripHeight ? { minHeight: stripHeight } : undefined}
      >
        {panel}
      </div>
    );
  }
  if (where === 'note') {
    return (
      <div className="vf-mic-note">
        <i className="fa fa-exclamation-triangle" aria-hidden="true" /> {t(TITLE[kind])}
        {' · '}
        <button type="button" onClick={show}>
          {t('MIC_ADVICE_HOW')}
        </button>
        {panel}
      </div>
    );
  }
  return (
    <div
      className="vf-mic-strip"
      role="alert"
      ref={(el) => {
        if (el) stripHeight = el.offsetHeight;
      }}
    >
      <i className="fa fa-exclamation-triangle" aria-hidden="true" />
      <span className="vf-mic-strip-text">
        <b>{t(TITLE[kind])}</b> {t('MIC_ADVICE_WHY')}
      </span>
      <button type="button" className="vf-mic-strip-how" onClick={show}>
        {t('MIC_ADVICE_HOW')}
      </button>
      <button
        type="button"
        className="vf-mic-strip-x"
        onClick={show}
        aria-label={t('MIC_ADVICE_HIDE')}
        title={t('MIC_ADVICE_HIDE')}
      >
        <i className="fa fa-times" aria-hidden="true" />
      </button>
      {panel}
    </div>
  );
};

MicAdvice.propTypes = {
  label: PropTypes.string,
  where: PropTypes.oneOf(['strip', 'note']).isRequired,
};

export default MicAdvice;
