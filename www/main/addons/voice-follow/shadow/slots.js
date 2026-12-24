// Blind A/B: the two bundles (a model with its own follower) under the labels A and B. Which
// bundle is A is drawn once per computer and kept, so a tester's feedback on "A" is always about
// the same bundle; nothing on screen names a bundle. Each session records the mapping
// (session.json `slots`), so results are read back per bundle.
const BUNDLES = ['zipformer', 'v6'];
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

// The label a bundle runs under: 'A' or 'B'.
const labelOf = (bundle) => (slots().A === bundle ? 'A' : 'B');

module.exports = { BUNDLES, slots, labelOf };
