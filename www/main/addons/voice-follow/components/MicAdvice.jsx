// The microphone card on the Khalis Autopilot start screen: the picker (children) and, for as long as the
// input picked is not the mixer (rules: micReminder.js), a red warning joined under it. It cannot be
// closed. Its button opens the connection guide (ConnectGuide.jsx): one question at a time, from the
// livestream computer to the mixer heard through the right input.
import React, { useEffect, useState } from 'react';
import PropTypes from 'prop-types';
import { i18n } from '../../../common/i18n';
import { micKind } from '../../../common/mic-check';
import ConnectGuide from './ConnectGuide';

const { shell } = require('electron');
const { choose, reminderKind, shouldWarn, subscribe } = require('./micReminder');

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

const MicAdvice = ({ label, guide = {}, children }) => {
  const [, redraw] = useState(0);
  const [open, setOpen] = useState(false);
  useEffect(() => subscribe(() => redraw((n) => n + 1)), []);
  const kind = reminderKind(micKind(label), label);
  const shown = !!shell && shouldWarn(kind, label);
  // Load the guide's fonts as soon as the warning shows, so the guide opens complete.
  useEffect(() => {
    if (shown) loadGuideFonts();
  }, [shown]);

  const panel = open && (
    <ConnectGuide
      {...guide}
      onPhone={
        guide.onPhone &&
        (() => {
          setOpen(false);
          guide.onPhone();
        })
      }
      onClose={() => setOpen(false)}
      onChoose={(choice) => {
        setOpen(false);
        // About the input picked now, which may not be the one the guide was opened for. The other
        // answers only close the guide: the warning stays.
        if (choice === 'mixer') choose(label, 'mixer');
      }}
    />
  );

  // The guide is always the second child here, whether the warning shows or not, so it stays open, on
  // the same screen, when the input picked in it changes that: the mixer picked makes the warning go,
  // a webcam picked brings it back.
  return (
    <>
      <div className={`vf-mic-card${shown ? ' is-warning' : ''}`}>
        {children}
        {shown && (
          <div className="vf-mic-warn">
            <span className="vf-mic-warn-text" role="alert">
              <b>{t(TITLE[kind])}</b> <span className="vf-mic-warn-why">{t('MIC_ADVICE_WHY')}</span>
            </span>
            <button type="button" className="vf-mic-warn-how" onClick={() => setOpen(true)}>
              {t('MIC_ADVICE_HOW')}
            </button>
          </div>
        )}
      </div>
      {panel}
    </>
  );
};

MicAdvice.propTypes = {
  label: PropTypes.string,
  children: PropTypes.node,
  // For the connection guide: the inputs, the one picked, and what its buttons do
  // ({ mics, shownMic, chosenMic, onPickMic, onStart, and onPhone where a phone can be the microphone }).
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
