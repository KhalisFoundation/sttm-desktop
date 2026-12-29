// The Ardas hold (no app state; unit-tested in ardasHold.test.js). While the Ardas is said the
// Waheguru slide is up. The Ardasi Singh may say a pangti of Gurbani in it, most often two together:
// that is part of the Ardas and the slide stays. These rules tell such a pangti from a Shabad that
// is really being read, and the end of the Ardas from its middle.
// ng is the hold state of VoiceFollow.jsx (ngFresh). Only verse IDs, Shabad IDs and times are kept
// here, never any text.
/* eslint-disable no-param-reassign */ // ng: the hold's own state, updated in place

// A Shabad read out goes on pangti after pangti: it ends the hold once this many different pangtis
// of it (told apart by verse ID) have been found...
const ARDAS_READ_LINES = 3;
const ARDAS_READ_SPAN_MS = 4000; // ...the last at least this long after the first
// ...or two, when they are still being found this long after the first: a short Hukamnama, or one of
// which only two pangtis are recognised. (Two pangtis said together in the Ardas take about 10 s.)
const ARDAS_READ_TWO_MS = 60000;
const ARDAS_READ_KEEP_MS = 90000; // ...and all of them within this (a slow reading too)
// The Ardas ends with a Jaikara and the Fateh (simran.js, callAt). Heard this long or more after the
// Ardas was recognised, the Ardas is over: from then on the first Shabad found is shown at once, so
// the Hukamnama does not wait. (91 Ardas in field logs of Dec 26-28 2026: such a call came after
// the Ardas in 63, in the middle of it in 1.) Not sooner: a Jaikara or Fateh is also said near the
// start. In 78 of those Ardas played through the app, such an opening one came up to 93 s after the
// Ardas was recognised, and the earliest closing one 160 s after.
const ARDAS_CALL_MS = 120000;
// The Ardas recognised again within this of its start is the same Ardas: its start stays.
const ARDAS_SAME_MS = 10 * 60 * 1000;
// A Shabad shown during an Ardas has been read on once the follower has gone to the very next
// pangti (or, one missed, the one after it) ARDAS_NEXT_MOVES times. Until then the Waheguru slide comes back as soon as, for
// ARDAS_BACK_MS, there was no such move, hardly anything heard fitted the Shabad on screen
// (ARDAS_FIT_SHARE of the decodes), a voice was heard in ARDAS_BACK_VOICED of the classifier
// windows (the voice flag misses the Ardas voice over the hall for a window or two) and nobody was
// singing (ARDAS_BACK_SUNG). Checked again and again for ARDAS_CHECK_MS, not once.
const ARDAS_NEXT_MOVES = 3;
const ARDAS_BACK_MS = 12000;
const ARDAS_FIT_SHARE = 0.2;
const ARDAS_BACK_VOICED = 0.3;
const ARDAS_BACK_SUNG = 0.3;
const ARDAS_CHECK_MS = 60000;
const PROBATION_MS = 20000; // a Shabad found during katha must move on, or it was a quote

// The Jaikara or Fateh that ends the Ardas was heard.
const ardasEnded = (ng) =>
  !!ng.ardasAt && ((ng.simran && ng.simran.callAt) || 0) - ng.ardasAt >= ARDAS_CALL_MS;

// Is this the time after an Ardas, when the Hukamnama is read out? From when the Ardas was last going on
// (ng.ardasOn), not from its start: an Ardas can be long.
const afterArdas = (ng, now) => {
  const at = Math.max(ng.ardasAt || 0, ng.ardasOn || 0);
  return at > 0 && now - at < ARDAS_SAME_MS;
};

// The Ardas was recognised. Recognised again after a Shabad came up in the middle of it, it is
// still the same Ardas; after its closing Jaikara or Fateh, or much later, it is another one.
function ardasSeen(ng, now) {
  if (ng.hold && ng.hold.kind === 'ardas') return;
  if (ng.ardasAt && now - ng.ardasAt < ARDAS_SAME_MS && !ardasEnded(ng)) return;
  ng.ardasAt = now;
}

// Is what these pangtis are of (a Shabad, or a Bani) being read on? Notes the pangti found now.
// Without a verse ID the pangtis cannot be told apart: then the same one found again
// ARDAS_READ_SPAN_MS later counts. heardVerseId: the pangti heard now, where cand.verseId is the one
// the search first found of this Shabad and stays the same.
function noteLine(ng, of, cand, now) {
  if (!ng.heldLines) ng.heldLines = {};
  const seen = ng.heldLines[of] || {};
  Object.keys(seen).forEach((k) => {
    if (now - seen[k] > ARDAS_READ_KEEP_MS) delete seen[k];
  });
  const verseId = cand.heardVerseId != null ? cand.heardVerseId : cand.verseId;
  const key = verseId != null ? `v${verseId}` : 'shabad';
  const times = Object.values(seen);
  const first = times.length ? Math.min(...times) : null;
  if (seen[key] == null) seen[key] = now;
  ng.heldLines[of] = seen;
  if (first == null || now - first < ARDAS_READ_SPAN_MS) return false;
  if (verseId == null) return true;
  const lines = Object.keys(seen).filter((k) => k !== 'shabad').length;
  return lines >= ARDAS_READ_LINES || (lines === 2 && now - first >= ARDAS_READ_TWO_MS);
}

// Is this Shabad being read on? A Bani whose pangtis are spread over many Shabad IDs (Jaap Sahib)
// is counted as the one Bani too (cand.poolBani, set by the search that found it as that Bani).
function readOn(ng, cand, now) {
  const shabad = noteLine(ng, cand.shabadId, cand, now);
  const bani = cand.poolBani != null && noteLine(ng, `pool:${cand.poolBani}`, cand, now);
  return shabad || bani;
}

// Does this Shabad end the Ardas hold? At once when the Ardas is over, else when read on.
const endsArdas = (ng, cand, now) => ardasEnded(ng) || readOn(ng, cand, now);

// The probation of a Shabad that ends the hold going on now. kind 'ardas': shown in the middle of
// the Ardas, checked with ardasGoesOn. ofArdas: the hold it ended was the Ardas, over or not.
const startProbation = (ng, shabadId, now) => ({
  until: now + PROBATION_MS,
  progress: 0,
  since: now,
  next: { n: 0, t: now },
  kind: ng.hold.kind === 'ardas' && ardasEnded(ng) ? 'talk' : ng.hold.kind,
  ofArdas: ng.hold.kind === 'ardas',
  shabadId,
});

// The screen moved to another Shabad during the probation: that one gets its own.
const moveProbation = (p, shabadId, now) => ({
  ...p,
  until: now + PROBATION_MS,
  progress: 0,
  since: now,
  next: { n: 0, t: now },
  shabadId,
});

// The Shabad on probation was read on: a real one (the Hukamnama after an Ardas, kirtan). The hold
// it ended is over, and what comes later is judged afresh, not as that Ardas going on.
function probationPassed(ng) {
  if (ng.probation && ng.probation.ofArdas) {
    ng.talkRecent = null;
    ng.recentKind = null;
  }
  ng.probation = null;
}

// The follower is on pangti lineIndex; followLine is where it was (null: its first fix, no move).
function noteNextMove(p, followLine, lineIndex, now) {
  if (!p || followLine == null) return;
  if (lineIndex !== followLine + 1 && lineIndex !== followLine + 2) return;
  p.next = { n: p.next.n + 1, t: now };
}

const ardasReadOn = (p) => p.next.n >= ARDAS_NEXT_MOVES;
const ardasCheckOver = (p, now) => now - p.since >= ARDAS_CHECK_MS;

// By what was heard, the Ardas goes on after a Shabad was shown during it. Never after its closing
// Jaikara or Fateh: then the Shabad on screen is the Hukamnama.
function ardasGoesOn(ng, now) {
  if (ardasEnded(ng)) return false;
  if (now - ng.probation.next.t < ARDAS_BACK_MS) return false;
  const lo = now - ARDAS_BACK_MS;
  const sm = ng.sm.filter((x) => x.t >= lo);
  if (sm.length < 4) return false;
  if (sm.filter((x) => x.voice).length < sm.length * ARDAS_BACK_VOICED) return false;
  if (sm.filter((x) => x.sung).length > sm.length * ARDAS_BACK_SUNG) return false;
  const hops = ng.hops.filter((h) => h.t >= lo);
  return hops.filter((h) => h.fit).length <= hops.length * ARDAS_FIT_SHARE;
}

// A hold is raised over what is on screen (shabadId, its lines). before: the Shabad from before the
// Ardas, which the search drifts back to, so the lock gate asks more of it. A Shabad that came up in
// the middle of the Ardas is not that one: it may be the Hukamnama, and must be able to come back.
// Nothing stays on probation under a hold.
function holdRaised(ng, shabadId, lines, midArdas) {
  ng.before = midArdas ? null : shabadId;
  ng.beforeLines = midArdas ? [] : lines.slice();
  ng.probation = null;
}

// What a lock keeps of the hold state (the rest starts afresh with the new Shabad). manual: the
// sevadaar's own pick, which is never on probation: the slide does not come back over it that way.
const keptByLock = (ng, manual = false) => ({
  talkRecent: ng.talkRecent, // a hold just ended: the shorter re-trigger
  recentKind: ng.recentKind,
  probation: manual ? null : ng.probation, // a Shabad found during katha or the Ardas: must move on
  ardasOn: ng.ardasOn,
  ardasAt: ng.ardasAt, // the Ardas may still be going on: its closing Jaikara is timed from here
});

module.exports = {
  ARDAS_CALL_MS,
  ARDAS_SAME_MS,
  ARDAS_BACK_MS,
  ARDAS_CHECK_MS,
  ARDAS_READ_KEEP_MS,
  PROBATION_MS,
  ardasEnded,
  ardasSeen,
  readOn,
  endsArdas,
  afterArdas,
  startProbation,
  moveProbation,
  probationPassed,
  noteNextMove,
  ardasReadOn,
  ardasCheckOver,
  ardasGoesOn,
  holdRaised,
  keptByLock,
};
