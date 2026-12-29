// Someone speaking (katha, an announcement) while a Shabad is on screen (no app state; unit-tested in
// spoken.test.js). The full katha check (ngTalkOk in VoiceFollow.jsx) needs 30 s, because it also stops
// Autopilot from choosing a Shabad. This one only puts the Waheguru slide up, and the Shabad heard again
// takes it down, so it can answer sooner. Windows: the speech-or-singing classifier's, about 2 s each,
// { t, plain, sung }; plain = spoken, with no singing and little music.
const SPOKEN_OF = 6; // of this many windows in a row (about 12 s)...
const SPOKEN_MIN = 5; // ...this many are plainly spoken: someone is speaking
const SPOKEN_KEEP_OF = 5; // the slide is up already (Simran just ended) and of this many windows...
const SPOKEN_KEEP_MIN = 3; // ...this many are plainly spoken: it stays up
// Nothing spoken for this long: they are done. (A few sound like music.) By time, not by a number of windows:
// a slow computer has fewer, longer ones.
const SPOKEN_OVER_MS = 28000;
const SPOKEN_OVER_MIN = 6; // windows heard in that time, or too little is known
const SPOKEN_FRESH_MS = 5000; // the last window is this recent, or nothing is known
const SPOKEN_FIT_MS = 8000; // the Shabad on screen has not been heard for this long
const SPOKEN_AFTER_LOCK_MS = 20000; // a Shabad just found is given this long first

// Katha: a pangti said in it is shown only when it is clearly the one heard, and the slide comes back this
// long after it was last heard, while someone goes on speaking...
const KATHA_BACK_MS = 5000;
const KATHA_BACK_BANI_MS = 12000; // over a Bani: it may be a reading that has just begun, not a quote
// ...until the follower has moved on this many times: the Shabad is being read, not quoted.
const KATHA_READ_MOVES = 3;

const last = (sm, n, now) => {
  const w = sm.slice(-n);
  return w.length === n && now - w[n - 1].t <= SPOKEN_FRESH_MS ? w : [];
};
const plainOf = (w) => w.filter((x) => x.plain).length;

// Is someone speaking now?
const spokenNow = (sm, now) => plainOf(last(sm, SPOKEN_OF, now)) >= SPOKEN_MIN;

// The slide is up already: is someone speaking, so that it should stay?
const spokenOn = (sm, now) => plainOf(last(sm, SPOKEN_KEEP_OF, now)) >= SPOKEN_KEEP_MIN;

// Nobody is speaking any more: a slide the sevadaar took down may go up again the next time.
const spokenOver = (sm, now) => {
  if (!last(sm, 1, now).length || now - sm[0].t < SPOKEN_OVER_MS) return false;
  const w = sm.filter((x) => now - x.t <= SPOKEN_OVER_MS);
  return w.length >= SPOKEN_OVER_MIN && plainOf(w) === 0;
};

// Does the slide go up? heardAt: when the Shabad on screen was last heard; lockedAt: when it was found.
const spokenSlide = (sm, now, { heardAt, lockedAt }) =>
  now - (heardAt || 0) >= SPOKEN_FIT_MS &&
  now - (lockedAt || 0) >= SPOKEN_AFTER_LOCK_MS &&
  spokenNow(sm, now);

// The follower moved on while a pangti is shown in the katha: is the Shabad being read? (The katha is over.)
const kathaMove = (katha) => ({ ...katha, moves: katha.moves + 1 });
const kathaRead = (katha) => katha.moves >= KATHA_READ_MOVES;

// The pangti said in the katha is over and the katha goes on: does the slide come back?
const kathaBack = (sm, now, heardAt, bani = false) =>
  now - (heardAt || 0) >= (bani ? KATHA_BACK_BANI_MS : KATHA_BACK_MS) && spokenOn(sm, now);

// A Shabad is opened while someone may be speaking: what is kept. ng: { sm, katha, chosen, spokenSkip } before it.
// - The sevadaar's pick: no slide over it, and no quoted pangti in its place, before the speaking is over.
// - Autopilot's: a pangti said in the katha (found), so the slide comes back after it. What the sevadaar had
//   chosen is no longer on screen, unless it is the same Shabad.
const spokenAtLock = (ng, now, { manual, same }) => {
  if (manual) {
    const talk = !!ng.spokenSkip || !!ng.katha || spokenOn(ng.sm, now);
    return { spokenSkip: talk, chosen: talk ? { moves: 0 } : null, katha: null };
  }
  if (same && ng.spokenSkip) return { spokenSkip: true, chosen: ng.chosen, katha: null };
  const talk = !!ng.katha || (!!ng.spokenSkip && spokenOn(ng.sm, now));
  return { spokenSkip: false, chosen: null, katha: talk ? { moves: 0, found: true } : null };
};

module.exports = {
  spokenAtLock,
  spokenNow,
  spokenOn,
  spokenOver,
  spokenSlide,
  kathaMove,
  kathaRead,
  kathaBack,
};
