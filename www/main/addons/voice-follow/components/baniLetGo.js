// A read Bani is on screen and the reader has gone on to another one (no app state; unit-tested in
// baniLetGo.test.js). A Bani is left only for a Shabad that clearly beats it, so with the next Bani heard
// less clearly the finished one stayed up (Jaap Sahib after Japji Sahib: up to a minute; from a blank screen: 5 s).
// When almost nothing heard has fitted the Bani for a while, Autopilot searches again as from a blank screen.
// The Bani stays on screen meanwhile, and a reader still in it is followed there again (baniHeardAgain).
// Not in a Simran: the Waheguru slide is for that.
// hops: the decodes scored against the Bani on screen, { t, fit, simran }, about two a second while someone is
// heard; simran: that decode is mostly Waheguru.
// Read: this many of its pangtis were followed (a pauri of Japji Sahib sung in kirtan: 15 at most).
const LET_GO_READ = 20;
const LET_GO_MS = 12000; // nothing fits for this long...
const LET_GO_HEARD = 16; // ...at least this many decodes (a pause says nothing)...
const LET_GO_FITS = 2; // ...and at most this many of them fitted: one or two can fit by chance
const LET_GO_SIMRAN = 2; // this many of them mostly Waheguru: a Simran

// Nitnem Banis read one after another: Japji, Jaap, Tav Prasad Savaiye, Chaupai, Anand Sahib (all 40 pauris).
// Not the short Anand Sahib (1000): it is sung at the end of kirtan, and in the Simran after it a search opened a
// Shabad where the Waheguru slide belongs.
const LET_GO_BANIS = [2, 4, 6, 7, 9, 10];

// read: how many of its pangtis were followed; movedAt: when the follower last moved on through it; shownAt: when
// it was found, or came back from under a slide.
const baniLetGo = (bani, hops, now, { read, movedAt, shownAt }) => {
  if (!LET_GO_BANIS.includes(Number(bani)) || read < LET_GO_READ) return false;
  if (now - Math.max(movedAt || 0, shownAt || 0) < LET_GO_MS) return false;
  const w = hops.filter((h) => now - h.t < LET_GO_MS);
  if (w.filter((h) => h.simran).length >= LET_GO_SIMRAN) return false;
  return w.length >= LET_GO_HEARD && w.filter((h) => h.fit).length <= LET_GO_FITS;
};

// While Autopilot searches, the Bani let go of may be heard again: read fast, or not heard well for a while.
// Its pangtis from a little before its place to well after it are listened for.
const BACK_BEFORE = 3;
const BACK_AFTER = 40;
const BACK_FIT = 0.8; // clearly that pangti...
const BACK_HITS = 2; // ...in this many decodes in a row

// letGo: { lines, at, hits }: the Bani's pangtis for comparing, its place, and the decodes in a row so far.
// match(heard, lines) gives { s, index }. Returns { hits, line }: line is the pangti to go back to, or null.
const baniHeardAgain = ({ lines, at, hits }, heard, match) => {
  const from = Math.max(0, at - BACK_BEFORE);
  const m = heard ? match(heard, lines.slice(from, at + BACK_AFTER + 1)) : null;
  if (!m || m.index < 0 || m.s < BACK_FIT) return { hits: 0, line: null };
  return { hits: hits + 1, line: hits + 1 >= BACK_HITS ? from + m.index : null };
};

module.exports = {
  baniLetGo,
  baniHeardAgain,
  LET_GO_READ,
  LET_GO_BANIS,
  LET_GO_MS,
  LET_GO_HEARD,
  LET_GO_FITS,
  LET_GO_SIMRAN,
};
