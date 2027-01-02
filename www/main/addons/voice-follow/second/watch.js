// Can this computer run two full models at once? Each window's harness reports the audio waiting for
// its model. Late without a break for BEHIND_S seconds, or a computer busy for a minute (the
// harness's own check, VoiceFollow.jsx), in either window, stops the second model (client.js): the
// test never slows down the other one.
const LATE_S = 0.5; // audio waiting (as pace.js BEHIND_S)
const BEHIND_S = 10;

function createWatch({ now = Date.now } = {}) {
  let since = null;
  let onBehind = null;
  // Stops the second model. False when there is none to stop.
  const trip = (why) => {
    const f = onBehind;
    onBehind = null;
    if (f) f(why);
    return !!f;
  };
  return {
    trip,
    observe(waiting) {
      if (waiting <= LATE_S) since = null;
      else if (since == null) since = now();
      else if (now() - since >= BEHIND_S * 1000) trip({ waiting });
    },
    // f({ waiting } or { busy }), once; null stops watching.
    arm(f) {
      since = null;
      onBehind = f;
    },
  };
}

module.exports = { createWatch, watch: createWatch(), LATE_S, BEHIND_S };
