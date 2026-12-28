// Respect the slide the sevadaar puts up (pure; unit-tested in slideRespect.test.js).
//
// While Autopilot follows, every pangti it puts on screen takes a Waheguru, Mool Mantra, blank
// or announcement slide down. A slide the sevadaar has just asked for must not go like that: for
// SLIDE_HOLD_MS after the button is pressed Autopilot goes on listening but leaves the screen
// alone. After that its next pangti takes the slide down, as before. Pressing the button again
// starts the time again, also when the slide on screen was Autopilot's own.
const { SEVADAAR_HOLD_MS } = require('./lineRespect');

const SLIDE_HOLD_MS = SEVADAAR_HOLD_MS; // as long as a pangti the sevadaar picks is kept

function createSlideRespect() {
  let askedAt = null;
  const leftMs = (now) => (askedAt == null ? 0 : Math.max(0, askedAt + SLIDE_HOLD_MS - now));
  return {
    // The sevadaar pressed a slide button (here or on a controller).
    asked(now) {
      askedAt = now;
    },
    // The hold is over: Autopilot put its own slide up, or the sevadaar tapped a Shabad to open.
    release() {
      askedAt = null;
    },
    leftMs,
    // `up`: a slide is on screen now (the sevadaar may have taken theirs down already).
    holds: (now, up) => !!up && leftMs(now) > 0,
  };
}

// One screen, one hold: the slide buttons and Autopilot share this one.
const slideRespect = createSlideRespect();

module.exports = { createSlideRespect, slideRespect, SLIDE_HOLD_MS };
