// The models are not in the installer: the first Start downloads them (engine/model-manager.js). Before
// that, one line says so. During it: after Start, a screen of its own names each file and how far it is;
// after Stop, one bar on the start screen.
import React, { useEffect, useState } from 'react';
import PropTypes from 'prop-types';
import { i18n } from '../../../common/i18n';

const engine = require('../engine');

const t = (key, values) => i18n.t(`VOICE_FOLLOW.${key}`, values);

/** The download going on now ({ percent, mb, totalMb, files }), or null. */
export const useModelDownload = () => {
  const [now, setNow] = useState(engine.downloading);
  useEffect(() => {
    setNow(engine.downloading()); // it may have moved on since the first drawing
    return engine.onDownload(setNow);
  }, []);
  return now;
};

const ICONS = { full: 'fa-microphone', light: 'fa-bolt', classifier: 'fa-music' };

const Bar = ({ percent, label }) => (
  <div
    className="vf-dl"
    role="progressbar"
    aria-label={label}
    aria-valuemin={0}
    aria-valuemax={100}
    aria-valuenow={percent}
  >
    <span className="vf-dl-bar" style={{ width: `${percent}%` }} />
  </div>
);
Bar.propTypes = { percent: PropTypes.number.isRequired, label: PropTypes.string.isRequired };

// One file: what it is for, and how far it is.
const FileRow = ({ file: { key, state, percent, totalMb } }) => {
  const name = key.toUpperCase();
  return (
    <li className={`vf-model-file is-${state}`}>
      <span className="vf-model-file-icon">
        <i className={`fa ${ICONS[key] || 'fa-file'}`} aria-hidden="true" />
      </span>
      <span className="vf-model-file-text">
        <span className="vf-model-file-name">{t(`MODEL_FILE_${name}`)}</span>
        <span className="vf-model-file-desc">{t(`MODEL_FILE_${name}_DESC`)}</span>
      </span>
      <span className="vf-model-file-state">
        {state === 'done' && <i className="fa fa-check-circle" aria-label={t('MODEL_DONE')} />}
        {state === 'downloading' && `${percent}%`}
        {state === 'waiting' && t('MODEL_SIZE', { mb: totalMb })}
        {state === 'failed' && t('MODEL_LATER')}
      </span>
    </li>
  );
};
FileRow.propTypes = {
  file: PropTypes.shape({
    key: PropTypes.string,
    state: PropTypes.string,
    percent: PropTypes.number,
    totalMb: PropTypes.number,
  }).isRequired,
};

const ModelDownload = ({ starting = false, children = null }) => {
  const now = useModelDownload();
  if (!now) {
    const mb = engine.downloadMb();
    return mb ? <div className="vf-hw vf-model-note">{t('MODEL_FIRST_TIME', { mb })}</div> : null;
  }
  const { percent, mb, totalMb, files = [] } = now;
  if (!starting) {
    return (
      <div className="vf-model">
        <div className="vf-model-title">{t('MODEL_TITLE')}</div>
        <Bar percent={percent} label={t('MODEL_TITLE')} />
        <div className="vf-status">{t('MODEL_PROGRESS', { mb, totalMb })}</div>
      </div>
    );
  }
  return (
    <div className="vf-model is-page">
      <div className="vf-model-mark">
        <i className="fa fa-cloud-download" aria-hidden="true" />
      </div>
      <div className="vf-model-title">{t('MODEL_TITLE')}</div>
      <div className="vf-model-desc">{t('MODEL_THEN_STARTS')}</div>
      <div className="vf-model-total">
        <Bar percent={percent} label={t('MODEL_TITLE')} />
        <div className="vf-model-numbers">
          <span>{t('MODEL_PROGRESS', { mb, totalMb })}</span>
          <span>{percent}%</span>
        </div>
      </div>
      <ul className="vf-model-files">
        {files.map((file) => (
          <FileRow key={file.key} file={file} />
        ))}
      </ul>
      {children}
    </div>
  );
};

// starting: Start was pressed, so Autopilot goes on by itself after the download. children: the Stop button.
ModelDownload.propTypes = { starting: PropTypes.bool, children: PropTypes.node };

export default ModelDownload;
