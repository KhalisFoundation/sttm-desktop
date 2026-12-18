// SettlingTracker: scores every frame with the window that has heard the most audio after it,
// without waiting for that window (a port of the iPhone app's SettlingTracker.swift).
//
// Each 0.48 s hop the model sees an 8 s window. Frames near its right edge are decoded with little
// audio after them and are the least reliable; later windows decode them better. The tracker itself
// (`settled`) takes a frame only once it is 2.0 s back from a window's end. To keep the display fast,
// each hop runs a throwaway copy of the settled tracker over the newer frames, up to the right
// context, and shows what that copy shows.
const { RIGHT_CONTEXT } = require('./ctc-tracker');

const SETTLE_FRAMES = 25;
const HEAD_SIZE = 47;

const slice = (window, heads, start, vocab, a, b) => ({
  frames: window.subarray((a - start) * vocab, (b - start) * vocab),
  heads: {
    base: heads.base.subarray((a - start) * HEAD_SIZE, (b - start) * HEAD_SIZE),
    first: heads.first.subarray((a - start) * HEAD_SIZE, (b - start) * HEAD_SIZE),
  },
  count: b - a,
});

class SettlingTracker {
  constructor(tracker) {
    this.settled = tracker;
    this.reset();
  }

  reset() {
    this.settled.reset();
    this.view = this.settled;
    this.settledEnd = 0;
    this.displayed = null;
    this.previous = null;
    this.changedAt = -Infinity;
    this.shown = null; // the card on screen: a verse id, 'simran' or a chant card
  }

  // The sevadaar put this verse on screen: follow on from it.
  guide(shabadPos, verseId) {
    this.settled.guide(shabadPos, verseId);
    this.view = this.settled;
    this.displayed = this.settled.shownVerseId;
    this.previous = null;
    this.changedAt = -Infinity;
    this.shown = verseId;
  }

  // One window: log-probs of frames [start, start + frames), stream-absolute, and its letter heads.
  // Frames at or after `upto` wait for a later window. Returns the new card, or null.
  hop(window, heads, start, frames, vocab, upto, text) {
    const from = Math.max(this.settledEnd, start);
    const settleTo = Math.max(from, Math.min(upto, start + frames - SETTLE_FRAMES));
    const t = (n) => (n + RIGHT_CONTEXT) / 12.5;
    if (settleTo > from) {
      const s = slice(window, heads, start, vocab, from, settleTo);
      this.settled.onHop(s.frames, s.count, vocab, text, t(settleTo), s.heads);
      this.settledEnd = settleTo;
    }
    let liveChanged = false;
    if (upto > settleTo) {
      const live = this.settled.copy();
      const s = slice(window, heads, start, vocab, settleTo, upto);
      live.onHop(s.frames, s.count, vocab, text, t(upto), s.heads);
      this.view = live;
    } else {
      this.view = this.settled;
    }
    const now = this.view.shownVerseId;
    // Going straight back to the previous verse before the settled tracker has taken in the frames
    // of that change is the live copy wavering on the same newest frames: hold the display.
    const wavering = now != null && now === this.previous && this.settledEnd < this.changedAt;
    let verse = null;
    if (now !== this.displayed && !wavering) {
      this.previous = this.displayed;
      this.changedAt = upto;
      this.displayed = now;
      verse = now;
      liveChanged = true;
    }
    // The card: a chant, the simran card, else the verse that just came up.
    let next = null;
    if (this.view.chant != null) next = this.view.chant;
    else if (this.view.isShowingSimran) next = 'simran';
    else if (liveChanged && verse != null) next = verse;
    if (next != null && next !== this.shown) {
      this.shown = next;
      return next;
    }
    return null;
  }
}

module.exports = { SettlingTracker };
