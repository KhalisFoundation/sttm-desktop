import React, { useEffect, useLayoutEffect, useRef } from 'react';
import PropTypes from 'prop-types';

const { fitSlide, SCALE } = require('../utils/auto-fit');

// The box a pangti and its translations are in. With auto-fit on it keeps their text inside.
const FitSlide = ({ autoFit, className, children }) => {
  const slideRef = useRef(null);

  // After every draw (a new pangti, another font size or translation) and before it is painted, so
  // the text is never seen at the wrong size.
  useLayoutEffect(() => {
    if (autoFit) fitSlide(slideRef.current);
  });

  // What changes the room without a draw: the window, the padding or the info bar, and a font that
  // is loaded the first time it is used.
  useEffect(() => {
    if (!autoFit) return undefined;
    const slide = slideRef.current;
    const fit = () => fitSlide(slide);
    // The slide's own size does not depend on its text, so fitting never calls this again.
    const observer = new ResizeObserver(fit);
    observer.observe(slide);
    document.fonts.addEventListener('loadingdone', fit);
    return () => {
      observer.disconnect();
      document.fonts.removeEventListener('loadingdone', fit);
      slide.style.removeProperty(SCALE);
    };
  }, [autoFit]);

  return (
    <div className={`${className}${autoFit ? ' auto-fit' : ''}`} ref={slideRef}>
      {children}
    </div>
  );
};

FitSlide.propTypes = {
  autoFit: PropTypes.bool,
  className: PropTypes.string,
  children: PropTypes.node,
};

export default FitSlide;
