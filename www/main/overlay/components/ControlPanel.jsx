import React from 'react';
import PropTypes from 'prop-types';

import { CopyToClipboard } from './CopyToClipboard';
import OverlaySettings from './Options';
import { settingsObj } from '../utils/parse-overlay-options';

export const ControlPanel = ({ url }) => (
  <section className="control-panel">
    <OverlaySettings settingsObj={settingsObj} />
    <CopyToClipboard url={url} />
    {/* Same line, filling a whole screen: for a browser on each extra display. */}
    <CopyToClipboard url={`${url}fullscreen.html`} label="FULLSCREEN_URL" />
  </section>
);

ControlPanel.propTypes = {
  url: PropTypes.string,
};
