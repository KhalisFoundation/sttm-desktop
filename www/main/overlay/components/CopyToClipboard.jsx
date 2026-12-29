import React from 'react';
import PropTypes from 'prop-types';
import { i18n } from '../../common/i18n';
import { track } from '../../common/analytics';

const copy = require('copy-to-clipboard');

export const CopyToClipboard = ({ url, label = 'LIVE_URL', action = 'copy-overlay-url' }) => {
  const [copied, setCopied] = React.useState(false);

  const handleCopy = () => {
    copy(url);
    if (!copied) track('overlay', action);
    setCopied(true);
  };

  return (
    <div className="overlay-url">
      <p className="overlay-window-text live-url-header">{i18n.t(`BANI_OVERLAY.${label}`)}</p>
      <div className="url-container">
        <input
          type="text"
          className="url-text"
          onClick={handleCopy}
          onFocus={(event) => event.target.select()} // Select all text on focus
          onMouseLeave={() => setCopied(false)}
          readOnly={true}
          value={url}
        />
        <span className="export-btn" onClick={handleCopy} onMouseLeave={() => setCopied(false)}>
          <i className="fa fa-files-o cp-icon"></i>
        </span>
        <span className="tooltip">
          {copied ? i18n.t('BANI_OVERLAY.COPIED_URL') : i18n.t('BANI_OVERLAY.COPY_URL')}
        </span>
      </div>
    </div>
  );
};

CopyToClipboard.propTypes = {
  url: PropTypes.string,
  label: PropTypes.string,
  action: PropTypes.string,
};
