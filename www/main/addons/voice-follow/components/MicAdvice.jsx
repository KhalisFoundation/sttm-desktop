// The microphone reminder in the Voice Autopilot start screen (rules: micReminder.js).
//   where="strip": the red strip across the top of the panel
//   where="note" : one quiet line under the microphone picker, after the strip was closed
// Both open the connection guide (ConnectGuide.jsx): one question at a time, from the livestream
// computer to the mixer heard through the right input, with its answers that close the strip. The
// strip's X opens the guide too, so nobody closes the reminder without having seen how to connect.
import React, { useEffect, useState } from 'react';
import PropTypes from 'prop-types';
import { i18n } from '../../../common/i18n';
import { micKind } from '../../../common/mic-check';
import ConnectGuide from './ConnectGuide';

const { shell } = require('electron');
const { adviceFor, choose, chooseAtEnd, reminderKind, subscribe } = require('./micReminder');

const t = (key) => i18n.t(`VOICE_FOLLOW.${key}`);
// The guide's fonts are loaded ahead of the first click, so the guide never opens in a stand-in font.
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

const MicAdvice = ({ label, where, onPhone, guide = {} }) => {
  const [, redraw] = useState(0);
  // The input the panel was opened for (false when closed): the answer is saved for that input even if
  // the list of microphones changes while the panel is open.
  const [open, setOpen] = useState(false);
  useEffect(() => subscribe(() => redraw((n) => n + 1)), []);
  const kind = reminderKind(micKind(label), label);
  const advice = shell ? adviceFor(kind, label) : 'none';
  const shown = advice === where;
  // Load the guide's fonts as soon as the reminder shows, so the guide opens complete.
  useEffect(() => {
    if (shown) loadGuideFonts();
  }, [shown]);

  const panel = open && (
    <ConnectGuide
      {...guide}
      onPhone={() => {
        setOpen(false);
        if (guide.onPhone) guide.onPhone();
      }}
      onClose={() => setOpen(false)}
      onChoose={(choice) => {
        setOpen(false);
        // The end of the guide (Start) is about the input picked now, which may not be the one the
        // guide was opened for.
        if (choice === 'mixer' || choice === 'other') chooseAtEnd(kind, label, choice === 'mixer');
        else choose(open, choice);
      }}
    />
  );
  const show = () => setOpen(label);

  // The guide is always the second child here, whatever shows beside it (strip, note, its empty
  // space or nothing), so it stays open, on the same screen, when the input picked in it changes
  // what shows: the mixer picked makes the strip go, a webcam picked brings it back.
  const withPanel = (content) => (
    <>
      {content}
      {panel}
    </>
  );
  if (advice === 'none') return withPanel(null);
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
    return withPanel(
      where === 'note' ? null : (
        <div className="vf-mic-strip is-space" aria-hidden="true">
          {strip(true)}
        </div>
      ),
    );
  }
  if (where === 'note') {
    return withPanel(
      <div className="vf-mic-note">
        <i className="fa fa-exclamation-triangle" aria-hidden="true" /> {t(TITLE[kind])}
        {' · '}
        <button type="button" onClick={show}>
          {t('MIC_ADVICE_HOW')}
        </button>
      </div>,
    );
  }
  return withPanel(
    <div className="vf-mic-strip" role="alert">
      {strip(false)}
    </div>,
  );
};

MicAdvice.propTypes = {
  label: PropTypes.string,
  where: PropTypes.oneOf(['strip', 'note']).isRequired,
  // The strip offers "Use a phone" beside "How to connect" when this is given.
  onPhone: PropTypes.func,
  // For the connection guide: the inputs, the one picked, and what its buttons do
  // ({ mics, shownMic, chosenMic, onPickMic, onPhone, onStart }).
  guide: PropTypes.shape({
    mics: PropTypes.arrayOf(PropTypes.object),
    shownMic: PropTypes.object,
    chosenMic: PropTypes.string,
    onPickMic: PropTypes.func,
    onPhone: PropTypes.func,
    onStart: PropTypes.func,
  }),
};

export default MicAdvice;
