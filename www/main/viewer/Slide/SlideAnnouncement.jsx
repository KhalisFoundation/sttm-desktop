import React from 'react';
import PropTypes from 'prop-types';
import { useStoreState } from 'easy-peasy';
import ReactHtmlParser from 'html-react-parser';

const { slideStrings } = require('../../common/constants/slidedb');

// The Waheguru slide is one word for the whole sangat: it fills the screen (about a third of the
// screen height, kept inside the width on a narrow screen) whatever the announcement size is.
const WAHEGURU_SLIDE_SIZE = { fontSize: 'min(32vh, 22vw)' };

// A Guru Sahib's name slide is as large in the same way, over two lines of about the same length.
// The widths (110px is the slide's margins) keep the longest of the names inside the screen.
const GURU_NAME_SIZE = {
  fontSize: 'min(30vh, calc((100vw - 110px) / 6.8))',
  maxWidth: '6.8em',
  textWrap: 'balance',
};
const GURU_NAME_ENGLISH_SIZE = {
  fontSize: 'min(26vh, calc((100vw - 110px) / 9))',
  maxWidth: '9em',
  textWrap: 'balance',
};
const guruNames = slideStrings.dhanguruStrings;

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

  let size = getFontSize(announcementsFontSize);
  if (isWaheguruSlide) size = WAHEGURU_SLIDE_SIZE;
  else if (guruNames.some((name) => name.gurmukhi === miscSlideText)) size = GURU_NAME_SIZE;
  else if (guruNames.some((name) => name.english === miscSlideText)) size = GURU_NAME_ENGLISH_SIZE;

  return (
    <div className={`slide-announcement ${leftAlign ? 'slide-left-align' : ''}`}>
      <span
        style={size}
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
