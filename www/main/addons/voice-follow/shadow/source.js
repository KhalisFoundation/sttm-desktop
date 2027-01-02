// Who changed the screen: Voice Autopilot (an engine: 'zipformer' or 'sidak') or the sevadaar.
//
// Each change is credited to its origin, not guessed from what it looks like:
//   - an engine's screen calls run inside asEngine(), so every store write they make is that
//     engine's;
//   - a sevadaar input (a click or key in the window, a message from a phone or tablet
//     controller) makes the sevadaar the origin;
//   - a write with neither (the Shabad pane showing the line of a Shabad that just loaded, the
//     pane taking a slide down) follows from the last origin, so it is credited to it.
// watchScreen() reports each settled screen label with its origin.
let current = null; // the engine whose screen call is running
let origin = 'sevadaar'; // the last origin

function asEngine(engine, fn) {
  const prev = current;
  current = engine;
  origin = engine;
  try {
    return fn();
  } finally {
    current = prev;
  }
}

const markSevadaar = () => {
  origin = 'sevadaar';
};

const originNow = () => current || origin;

// Clicks and keys in the window are the sevadaar's (synthetic events are not).
function listenForSevadaar(win) {
  const mark = (e) => {
    if (e.isTrusted) markSevadaar();
  };
  win.addEventListener('pointerdown', mark, true);
  win.addEventListener('keydown', mark, true);
  return () => {
    win.removeEventListener('pointerdown', mark, true);
    win.removeEventListener('keydown', mark, true);
  };
}

// store: the easy-peasy store; labelOf(navigatorState) -> screen label; onChange(label, origin).
// Store listeners run inside each dispatch, so the origin is read while the writer is still on
// the stack. One click is several dispatches: the label is reported once they are all done.
function watchScreen(store, labelOf, onChange) {
  const keyOf = () => JSON.stringify(labelOf(store.getState().navigator));
  let seen = keyOf();
  let reported = seen;
  let changedBy = null;
  let queued = false;
  const flush = () => {
    queued = false;
    const label = labelOf(store.getState().navigator);
    const key = JSON.stringify(label);
    if (key === reported) return;
    reported = key;
    onChange(label, changedBy);
  };
  return store.subscribe(() => {
    const key = keyOf();
    if (key === seen) return;
    seen = key;
    changedBy = originNow();
    if (!queued) {
      queued = true;
      queueMicrotask(flush);
    }
  });
}

// What the screen shows, from the navigator state: the label watchScreen reports.
const labelOf = (nav) => ({
  shabadId: nav.activeShabadId ?? null,
  verseId: nav.activeVerseId ?? null,
  bani: nav.isSundarGutkaBani ? (nav.sundarGutkaBaniId ?? null) : null,
  ceremony: nav.isCeremonyBani ? (nav.ceremonyId ?? null) : null,
  slide: nav.isMiscSlide ? nav.miscSlideText || true : null,
});

module.exports = { asEngine, markSevadaar, originNow, listenForSevadaar, watchScreen, labelOf };
