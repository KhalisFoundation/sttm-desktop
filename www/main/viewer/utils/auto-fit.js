// Auto-fit (Settings, Display Options): the text of a slide gets smaller when it does not fit, and
// only then. Nothing on the slide is changed but the size of its letters.
//
// Every font size on the slide is the sevadaar's size times --auto-fit (Slide.jsx). It is worked out
// before the slide is painted, and from the full size every time: the next pangti is back at the
// sevadaar's size if it fits.

const SCALE = '--auto-fit';
const SMALLEST = 0.1;
const STEPS = 90; // from full size to the smallest, 1% at a time

const px = (value) => parseFloat(value) || 0;

// Does all of the slide's text have room between its margins, with no word wider than the slide?
const fits = (slide) => {
  const box = getComputedStyle(slide);
  const room = slide.clientHeight - px(box.paddingTop) - px(box.paddingBottom);
  let used = 0;
  const allInside = Array.from(slide.children).every((line) => {
    const { marginTop, marginBottom, overflowY } = getComputedStyle(line);
    used += line.getBoundingClientRect().height + px(marginTop) + px(marginBottom);
    // a line with a scrollbar of its own (the English of a ceremony) hides what has no room
    return (
      overflowY === 'visible' ||
      (line.scrollHeight <= line.clientHeight + 1 && line.scrollWidth <= line.clientWidth + 1)
    );
  });
  return allInside && used <= room + 1 && slide.scrollWidth <= slide.clientWidth + 1;
};

const fitSlide = (slide) => {
  const { style } = slide;
  style.removeProperty(SCALE);
  // A window that is hidden or not laid out yet has no room at all; it is fitted when it gets a size.
  if (!slide.clientHeight || fits(slide)) return;

  const at = (step) => 1 - (step * (1 - SMALLEST)) / STEPS;
  let tooBig = 0;
  let small = STEPS;
  while (small - tooBig > 1) {
    const step = Math.floor((tooBig + small) / 2);
    style.setProperty(SCALE, at(step));
    if (fits(slide)) small = step;
    else tooBig = step;
  }
  style.setProperty(SCALE, at(small));
};

module.exports = { fitSlide, fits, SCALE, SMALLEST };
