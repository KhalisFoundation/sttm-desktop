import React, { useEffect, useState } from 'react';
import PropTypes from 'prop-types';
import { useStoreState } from 'easy-peasy';
import { ipcRenderer } from 'electron';

import { Overlay, Switch } from '../../../common/sttm-ui';
import Announcement from './Announcement';
import { DhanGuru } from './DhanGuru';
import MiscSlides from './MiscSlides';

const AnnouncementPane = ({ onScreenClose, className }) => {
  const { isMiscSlide, isMiscSlideGurmukhi, isAnnouncement, miscSlideText } = useStoreState(
    (state) => state.navigator,
  );
  // const { setIsMiscSlideGurmukhi } = useStoreActions((state) => state.navigator);

  const [isGurmukhi, setIsGurmukhi] = useState(isMiscSlideGurmukhi);

  // The Blank slide takes the Bani Overlay off the stream, instead of leaving its empty box there.
  // (Runs after the effects of the slides below, so a slide's text is sent before the box returns.)
  const isBlankSlide = isMiscSlide && !isAnnouncement && miscSlideText === '';
  useEffect(() => {
    ipcRenderer.send('overlay-blank', { blank: isBlankSlide, slideUp: isMiscSlide });
  }, [isBlankSlide]);

  const changeGurmukhiLanguage = (value) => {
    if (isGurmukhi !== value) {
      setIsGurmukhi(value);
    }
  };

  return (
    <Overlay onScreenClose={onScreenClose} className={className}>
      <div className="addon-overlay">
        <header>
          <h2>Announcement</h2>
          <Switch
            title="Gurmukhi"
            controlId="gurmukhi-switch"
            className="gurmukhi-switch"
            value={isMiscSlideGurmukhi}
            onToggle={changeGurmukhiLanguage}
          />
        </header>
        <Announcement isGurmukhi={isGurmukhi} />
        <MiscSlides />
        <DhanGuru isGurmukhi={isGurmukhi} />
      </div>
    </Overlay>
  );
};

AnnouncementPane.propTypes = {
  onScreenClose: PropTypes.func,
  className: PropTypes.string,
};

export default AnnouncementPane;
