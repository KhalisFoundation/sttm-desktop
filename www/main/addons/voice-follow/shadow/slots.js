// Blind A/B: the two full speech models, each in the same harness (VoiceFollow.jsx), under the labels
// A and B. Which one is A is drawn once per computer and kept, so a tester's feedback on "A" is always
// about the same model; nothing on screen names a model. Each session records the mapping
// (session.json `slots`), so results are read back per model.
//   zipformer - the app's own Zipformer v1
//   sidak     - sidak-zip-v1, the same network with other weights (PR builds only)
const PACKS = { zipformer: 'speech-pack', sidak: 'speech-pack-sidak' }; // folders in voice-follow/
const BUNDLES = Object.keys(PACKS);
const KEY = 'vf-ab-slots';

let cached = null;

function slots() {
  if (cached) return cached;
  try {
    const kept = JSON.parse(window.localStorage.getItem(KEY) || 'null');
    if (kept && BUNDLES.includes(kept.A) && BUNDLES.includes(kept.B) && kept.A !== kept.B) {
      cached = kept;
      return cached;
    }
  } catch (_) {
    /* drawn again below */
  }
  const [A, B] = Math.random() < 0.5 ? BUNDLES : [...BUNDLES].reverse();
  cached = { A, B };
  try {
    window.localStorage.setItem(KEY, JSON.stringify(cached));
  } catch (_) {
    /* kept for this run */
  }
  return cached;
}

const other = (bundle) => BUNDLES.find((b) => b !== bundle);

module.exports = { PACKS, BUNDLES, slots, other };
