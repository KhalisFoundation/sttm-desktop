// The "Recording" sign at the right of the workspace bar. It shows only while Khalis Autopilot's
// sound is being recorded, which happens only after the sevadaar turned that on in Settings
// (engine/recorder.js). Pointing at it says why it is recording and offers to turn it off.
import React, { useEffect, useRef, useState } from 'react';
import { useStoreActions, useStoreState } from 'easy-peasy';
import { i18n } from '../../../common/i18n';

const t = (key) => i18n.t(`VOICE_FOLLOW.${key}`);
const CLOSE_MS = 250; // long enough to move from the sign onto the card under it

const RecordingSign = () => {
  const recording = useStoreState((state) => state.app.autopilotRecordingLive);
  const { setAutopilotRecording } = useStoreActions((actions) => actions.userSettings);
  const [open, setOpen] = useState(false);
  const closing = useRef(null);

  const show = () => {
    clearTimeout(closing.current);
    setOpen(true);
  };
  const hideSoon = () => {
    clearTimeout(closing.current);
    closing.current = setTimeout(() => setOpen(false), CLOSE_MS);
  };

  useEffect(() => {
    if (!open) return undefined;
    const onKey = (event) => {
      if (event.key === 'Escape') setOpen(false);
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [open]);
  useEffect(() => () => clearTimeout(closing.current), []);
  useEffect(() => {
    if (!recording) setOpen(false);
  }, [recording]);

  if (!recording) return null;

  return (
    <div className="shadow-rec" onMouseEnter={show} onMouseLeave={hideSoon}>
      <button
        type="button"
        className="shadow-rec-chip is-recording"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
        onFocus={show}
      >
        <span className="shadow-rec-dot" />
        {t('REC_SIGN')}
      </button>
      {open && (
        <div className="shadow-rec-pop" role="dialog" aria-label={t('REC_TITLE')}>
          <h4>{t('REC_TITLE')}</h4>
          <p>{t('REC_WHY')}</p>
          <p>{t('REC_WHAT')}</p>
          <p>{t('REC_HOW')}</p>
          <div className="shadow-rec-actions">
            <button
              type="button"
              className="shadow-rec-off"
              onClick={() => {
                setOpen(false);
                setAutopilotRecording(false);
              }}
            >
              {t('REC_OFF')}
            </button>
          </div>
        </div>
      )}
    </div>
  );
};

export default RecordingSign;
