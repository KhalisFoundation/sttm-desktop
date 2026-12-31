// The speech model is not in the installer: the first Start downloads it (engine/model-manager.js). Before
// that, one line says so; during it, a bar shows how far it is, whether or not Autopilot was stopped.
import React, { useEffect, useState } from 'react';
import PropTypes from 'prop-types';
import { i18n } from '../../../common/i18n';

const engine = require('../engine');

/** The download going on now ({ percent, mb, totalMb }), or null. */
export const useModelDownload = () => {
  const [now, setNow] = useState(engine.downloading);
  useEffect(() => {
    setNow(engine.downloading()); // it may have moved on since the first drawing
    return engine.onDownload(setNow);
  }, []);
  return now;
};

const ModelDownload = ({ starting = false }) => {
  const now = useModelDownload();
  if (!now) {
    const mb = engine.downloadMb();
    return mb ? (
      <div className="vf-hw vf-model-note">{i18n.t('VOICE_FOLLOW.MODEL_FIRST_TIME', { mb })}</div>
    ) : null;
  }
  const { percent, mb, totalMb } = now;
  return (
    <div className="vf-model">
      <div className="vf-model-title">{i18n.t('VOICE_FOLLOW.MODEL_TITLE')}</div>
      <div
        className="vf-dl"
        role="progressbar"
        aria-label={i18n.t('VOICE_FOLLOW.MODEL_TITLE')}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={percent}
      >
        <span className="vf-dl-bar" style={{ width: `${percent}%` }} />
      </div>
      <div className="vf-status">{i18n.t('VOICE_FOLLOW.MODEL_PROGRESS', { mb, totalMb })}</div>
      {starting && <div className="vf-status">{i18n.t('VOICE_FOLLOW.MODEL_THEN_STARTS')}</div>}
    </div>
  );
};

// starting: Start was pressed, so Autopilot goes on by itself after the download.
ModelDownload.propTypes = { starting: PropTypes.bool };

export default ModelDownload;
