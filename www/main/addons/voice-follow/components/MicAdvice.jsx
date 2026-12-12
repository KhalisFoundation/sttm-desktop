// The microphone reminder in the Voice Autopilot start screen (rules: micReminder.js).
//   where="strip": the red strip across the top of the panel
//   where="note" : one quiet line under the microphone picker, after the strip was closed
// Both open the sound setup panel: the "Which one are you?" part of the Sound Guide (what to plug
// in and what to buy, with working buy links), with the three answers that close the strip. The strip's X opens the panel
// too, so nobody closes the reminder without having seen how to connect.
import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import PropTypes from 'prop-types';
import { i18n } from '../../../common/i18n';
import { micKind } from '../../../common/mic-check';

const fs = require('fs');
const path = require('path');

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
// The guide's own "Which one are you?" part, copied from the guide by scripts/sound-guide-panel.js
// (run it again when the guide changes). It is read once, from the app's own files, and shown as is.
let guidePart = null;
const readGuidePart = () => {
  if (guidePart === null) {
    try {
      guidePart = fs.readFileSync(
        path.join(__dirname, '..', '..', '..', '..', 'assets', 'docs', 'sound-guide-panel.html'),
        'utf8',
      );
    } catch (e) {
      guidePart = '';
    }
  }
  return guidePart;
};
// Width of the guide's printed column: the part is laid out at this width and scaled to fit.
const GUIDE_WIDTH = 748;
// Smallest scale for the guide's part: its buy lines are then about 9.4px.
const MIN_ZOOM = 0.75;
// The guide's fonts are loaded ahead of the first click, so the panel never opens in a stand-in font.
const loadGuideFonts = () => {
  if (!document.fonts) return;
  ['19px "VF Guide Serif"', '14px "VF Guide Inter"', '700 14px "VF Guide Inter"'].forEach((f) =>
    document.fonts.load(f).catch(() => {}),
  );
};

const TITLE = {
  laptop: 'MIC_ADVICE_LAPTOP',
  webcam: 'MIC_ADVICE_WEBCAM',
  phone: 'MIC_ADVICE_PHONE',
  bluetooth: 'MIC_ADVICE_BLUETOOTH',
};

const SoundSetupPanel = ({ onClose, onChoose }) => {
  const cardRef = useRef(null);
  const guideRef = useRef(null);
  // The guide's part is scaled to the panel's width (full size when the window is wide enough), and
  // smaller on a short window so the answers stay in view. It never goes below MIN_ZOOM, where the
  // smallest text is still readable: on a very short window the panel scrolls instead.
  useLayoutEffect(() => {
    const fit = () => {
      const card = cardRef.current;
      const guide = guideRef.current;
      if (!card || !guide) return;
      const style = getComputedStyle(card);
      const inner =
        card.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
      let zoom = Math.min(1, inner / GUIDE_WIDTH);
      guide.style.zoom = zoom;
      // step down until nothing overflows (each step is one quick layout; at most about 20)
      while (card.scrollHeight > card.clientHeight && zoom > MIN_ZOOM) {
        zoom = Math.max(MIN_ZOOM, zoom - 0.02);
        guide.style.zoom = zoom;
      }
    };
    fit();
    if (document.fonts && document.fonts.ready) document.fonts.ready.then(fit);
    window.addEventListener('resize', fit);
    return () => window.removeEventListener('resize', fit);
  }, []);
  // Links in the guide open in the browser, never inside the app. The click is handled here and goes
  // no further: the app's own handler for links on the page (menu.js) would open it a second time.
  useEffect(() => {
    const guide = guideRef.current;
    if (!guide) return undefined;
    const onGuideClick = (e) => {
      const link = e.target.closest && e.target.closest('a[href]');
      if (!link) return;
      e.preventDefault();
      e.stopPropagation();
      const href = link.getAttribute('href');
      if (/^https:/i.test(href)) shell.openExternal(href);
    };
    guide.addEventListener('click', onGuideClick);
    return () => guide.removeEventListener('click', onGuideClick);
  }, []);
  // The latest onClose, so the keyboard handling below is set up once per opening (setting it up
  // again on every redraw would pull the focus back to the panel in the middle of tabbing).
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  useEffect(() => {
    // The panel takes the keyboard: Esc closes it, and no other key reaches the slides behind it.
    const onKey = (e) => {
      const card = cardRef.current;
      if (!card) return;
      e.stopPropagation();
      // Tab stays inside the panel; a key aimed at anything behind it does nothing.
      if (e.key === 'Tab') {
        const items = [...card.querySelectorAll('button, a[href]')];
        const at = items.indexOf(document.activeElement);
        let next = e.shiftKey ? at - 1 : at + 1;
        if (at < 0) next = e.shiftKey ? items.length - 1 : 0;
        e.preventDefault();
        items[(next + items.length) % items.length].focus();
        return;
      }
      if (!card.contains(document.activeElement)) {
        e.preventDefault();
        card.focus();
      }
      if (e.key === 'Escape') closeRef.current();
    };
    const opener = document.activeElement;
    document.addEventListener('keydown', onKey, true);
    if (cardRef.current) cardRef.current.focus();
    return () => {
      document.removeEventListener('keydown', onKey, true);
      // back to the button that opened the panel, if it is still on the screen
      if (opener && opener.isConnected && opener.focus) opener.focus();
    };
  }, []);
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
        {/* eslint-disable-next-line react/no-danger -- the guide's own part, shipped in the app */}
        <div
          className="vf-sound-guide"
          ref={guideRef}
          dangerouslySetInnerHTML={{ __html: readGuidePart() }}
        />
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

const MicAdvice = ({ label, where, onPhone }) => {
  const [, redraw] = useState(0);
  // The input the panel was opened for (false when closed): the answer is saved for that input even if
  // the list of microphones changes while the panel is open.
  const [open, setOpen] = useState(false);
  useEffect(() => subscribe(() => redraw((n) => n + 1)), []);
  const kind = reminderKind(micKind(label), label);
  const advice = shell ? adviceFor(kind, label) : 'none';
  const shown = advice === where;
  // Load the guide's part and fonts as soon as the reminder shows, so the panel opens complete.
  useEffect(() => {
    if (shown) {
      readGuidePart();
      loadGuideFonts();
    }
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
  // While the strip shows there is no note (and no empty line for it).
  // The strip's content. After the strip is closed, an invisible copy keeps its place (and wraps
  // like it at any window width), so nothing on the screen moves.
  const strip = (hidden) => (
    <>
      <i className="fa fa-exclamation-triangle" aria-hidden="true" />
      <span className="vf-mic-strip-text">
        <b>{t(TITLE[kind])}</b> {t('MIC_ADVICE_WHY')}
      </span>
      <button
        type="button"
        className="vf-mic-strip-how"
        onClick={show}
        tabIndex={hidden ? -1 : undefined}
      >
        {t('MIC_ADVICE_HOW')}
      </button>
      {/* The mixer comes first (the filled button); the phone is the quieter second choice. */}
      {onPhone && (
        <button
          type="button"
          className="vf-mic-strip-alt"
          onClick={onPhone}
          tabIndex={hidden ? -1 : undefined}
        >
          {t('PHONE_MIC_STRIP')}
        </button>
      )}
      <button
        type="button"
        className="vf-mic-strip-x"
        onClick={show}
        tabIndex={hidden ? -1 : undefined}
        aria-label={t('MIC_ADVICE_HIDE')}
        title={t('MIC_ADVICE_HIDE')}
      >
        <i className="fa fa-times" aria-hidden="true" />
      </button>
    </>
  );
  if (!shown) {
    return where === 'note' ? null : (
      <>
        <div className="vf-mic-strip is-space" aria-hidden="true">
          {strip(true)}
        </div>
        {panel}
      </>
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
    <div className="vf-mic-strip" role="alert">
      {strip(false)}
      {panel}
    </div>
  );
};

MicAdvice.propTypes = {
  label: PropTypes.string,
  where: PropTypes.oneOf(['strip', 'note']).isRequired,
  // The strip offers "Use a phone" beside "How to connect" when this is given.
  onPhone: PropTypes.func,
};

export default MicAdvice;
