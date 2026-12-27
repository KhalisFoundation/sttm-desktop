// A/B: the two full speech models, each in the same harness (VoiceFollow.jsx). They take turns: each
// Start of Voice Autopilot gives the screen to the one that did not drive the last time, after a Stop
// as after a restart of the app, and the other listens in the hidden window. The first is drawn by
// lot. Nothing on screen names a model or offers a choice.
//   zipformer - the app's own Zipformer v1
//   sidak     - sidak-zip-v1, the same network with other weights (PR builds only)
const PACKS = { zipformer: 'speech-pack', sidak: 'speech-pack-sidak' }; // folders in voice-follow/
const BUNDLES = Object.keys(PACKS);
const KEY = 'vf-ab-drove'; // the model that drove last
const other = (bundle) => BUNDLES.find((b) => b !== bundle);

let last = null;

// A model drives from now on: the next turn is the other's.
function drove(bundle) {
  last = bundle;
  try {
    window.localStorage.setItem(KEY, bundle);
  } catch (_) {
    /* kept for this run */
  }
}

// The model that drives at the next Start (main window only).
function turn() {
  if (!last) {
    try {
      last = window.localStorage.getItem(KEY);
    } catch (_) {
      /* drawn below */
    }
    if (!BUNDLES.includes(last)) drove(BUNDLES[Math.random() < 0.5 ? 0 : 1]);
  }
  return other(last);
}

module.exports = { PACKS, BUNDLES, KEY, turn, drove, other };
