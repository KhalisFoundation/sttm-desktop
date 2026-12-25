import React from 'react';
import PropTypes from 'prop-types';
import { useStoreState } from 'easy-peasy';

const SlideTeeka = ({ getFontSize, teekaObj, position }) => {
  const { content1FontSize, content2FontSize, content3FontSize, teekaSource } = useStoreState(
    (state) => state.userSettings,
  );
  const fontSizes = [content1FontSize, content2FontSize, content3FontSize];

  // Read while drawing (not one step later), so the arth is on screen with its pangti.
  const teekaString = (teekaObj && teekaObj.pu && teekaObj.pu[teekaSource]) || null;

  const customStyle = getFontSize(fontSizes[position]);

  return (
    teekaString && (
      <div className="slide-teeka" style={customStyle}>
        {teekaString}
      </div>
    )
  );
};

SlideTeeka.propTypes = {
  getFontSize: PropTypes.func,
  teekaObj: PropTypes.object,
  position: PropTypes.number,
};

export default SlideTeeka;
