import React from 'react';
import PropTypes from 'prop-types';
import { useStoreState } from 'easy-peasy';
import ReactHtmlParser from 'html-react-parser';

const { slideStrings } = require('../../common/constants/slidedb');

// The Waheguru slide is one word for the whole sangat: it fills the screen (about a third of the
// screen height, kept inside the width on a narrow screen) whatever the announcement size is.
const WAHEGURU_SLIDE_SIZE = { fontSize: 'min(32vh, 22vw)' };

const SlideAnnouncement = ({ getFontSize }) => {
  const { announcementsFontSize, leftAlign } = useStoreState((state) => state.userSettings);
  const { isMiscSlideGurmukhi, miscSlideText, isAnnouncement } = useStoreState(
    (state) => state.navigator,
  );
  let gurmukhi = true;

  if (isAnnouncement) {
    gurmukhi = isMiscSlideGurmukhi;
  }

  const isWaheguruSlide = !isAnnouncement && miscSlideText === slideStrings.waheguru;

  return (
    <div className={`slide-announcement ${leftAlign ? 'slide-left-align' : ''}`}>
      <span
        style={isWaheguruSlide ? WAHEGURU_SLIDE_SIZE : getFontSize(announcementsFontSize)}
        className={gurmukhi ? 'gurmukhi-announcement-slide' : ''}
      >
        {ReactHtmlParser(miscSlideText)}
      </span>
    </div>
  );
};

SlideAnnouncement.propTypes = {
  getFontSize: PropTypes.func,
};

export default SlideAnnouncement;
