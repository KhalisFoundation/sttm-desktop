/* eslint-disable no-param-reassign */ // ng: the hold's own state, updated in place
const test = require('node:test');
const assert = require('node:assert');
const A = require('./ardasHold');

// Shabad and verse IDs only: no Gurbani text is needed to test these rules.
const fresh = () => ({
  hold: null,
  simran: { callAt: 0 },
  ardasAt: 0,
  heldLines: null,
  probation: null,
  talkRecent: null,
  recentKind: null,
  sm: [],
  hops: [],
});
const T = 1000000;
const S = 1000;
const raise = (ng, kind, now) => {
  if (kind === 'ardas') A.ardasSeen(ng, now);
  ng.hold = { kind, since: now };
  ng.heldLines = null;
};
// As the lock gate does it: the hold ends, the Shabad is on probation, and the state is rebuilt.
const lock = (ng, shabadId, now) => {
  const probation = A.startProbation(ng, shabadId, now);
  const ended = { ...ng, probation, talkRecent: now, recentKind: ng.hold.kind, hold: null };
  return { ...fresh(), simran: ng.simran, ...A.keptByLock(ended) };
};
const find = (ng, shabadId, verseId, now) => A.endsArdas(ng, { shabadId, verseId }, now);
const voice = (from, n, sung = false) =>
  Array.from({ length: n }, (_, i) => ({ t: from + i * 2 * S, voice: true, sung }));

test('one or two pangtis said in the Ardas leave the slide up, however often they are found', () => {
  const ng = fresh();
  raise(ng, 'ardas', T);
  for (let i = 0; i < 20; i += 1) {
    assert.equal(find(ng, 100, 5001 + (i % 2), T + (30 + i * 3) * S), false);
  }
});

test('three different pangtis of one Shabad are a reading', () => {
  const ng = fresh();
  raise(ng, 'ardas', T);
  assert.equal(find(ng, 200, 7001, T + 30 * S), false);
  assert.equal(find(ng, 200, 7002, T + 36 * S), false);
  assert.equal(find(ng, 200, 7003, T + 42 * S), true);
});

test('three pangtis found at almost the same moment are not a reading', () => {
  const ng = fresh();
  raise(ng, 'ardas', T);
  [7001, 7002, 7003].forEach((v, i) => assert.equal(find(ng, 200, v, T + 30 * S + i * S), false));
});

test('pangtis of different Shabads, or far apart, do not add up', () => {
  const ng = fresh();
  raise(ng, 'ardas', T);
  assert.equal(find(ng, 100, 5001, T + 30 * S), false);
  assert.equal(find(ng, 200, 7001, T + 36 * S), false);
  assert.equal(find(ng, 100, 5002, T + 42 * S), false);
  assert.equal(find(ng, 100, 5003, T + 43 * S + A.ARDAS_READ_KEEP_MS), false);
});

test('three pangtis of a Bani spread over many Shabad IDs are a reading of that Bani', () => {
  const ng = fresh();
  raise(ng, 'ardas', T);
  const of = (shabadId, verseId, poolBani, s) =>
    A.endsArdas(ng, { shabadId, verseId, poolBani }, T + s * S);
  assert.equal(of(401, 8001, 4, 30), false);
  assert.equal(of(402, 8002, 4, 36), false);
  assert.equal(of(900, 9001, 6, 38), false, 'another Bani does not count');
  assert.equal(of(403, 8003, 4, 42), true);
});

test('one or two pangtis of such a Bani said in the Ardas leave the slide up', () => {
  const ng = fresh();
  raise(ng, 'ardas', T);
  for (let i = 0; i < 10; i += 1) {
    const cand = { shabadId: 401 + (i % 2), verseId: 8001 + (i % 2), poolBani: 4 };
    assert.equal(A.endsArdas(ng, cand, T + (30 + i * 4) * S), false);
  }
});

test("the sevadaar's own pick is never on probation, and the Ardas start is kept", () => {
  let ng = fresh();
  raise(ng, 'ardas', T);
  ng = lock(ng, 200, T + 70 * S);
  assert.equal(A.keptByLock(ng).probation.kind, 'ardas');
  assert.equal(A.keptByLock(ng, true).probation, null);
  assert.equal(A.keptByLock(ng, true).ardasAt, T);
});

test('the pangti heard now is counted, not the one the search first found of the Shabad', () => {
  const ng = fresh();
  raise(ng, 'ardas', T);
  const heard = (heardVerseId, s) =>
    A.endsArdas(ng, { shabadId: 200, verseId: 7001, heardVerseId }, T + s * S);
  assert.equal(heard(7001, 30), false);
  assert.equal(heard(null, 34), false, 'not known: the one first found');
  assert.equal(heard(7002, 38), false);
  assert.equal(heard(7002, 42), false);
  assert.equal(heard(7003, 46), true);
});

test('a slow reading, a pangti every 40 s, is a reading', () => {
  const ng = fresh();
  raise(ng, 'ardas', T);
  assert.equal(find(ng, 200, 7001, T + 30 * S), false);
  assert.equal(find(ng, 200, 7002, T + 70 * S), false);
  assert.equal(find(ng, 200, 7003, T + 110 * S), true);
});

test('a short Hukamnama of which only two pangtis are found still ends the hold', () => {
  const ng = fresh();
  raise(ng, 'ardas', T);
  assert.equal(find(ng, 200, 7001, T + 30 * S), false);
  assert.equal(find(ng, 200, 7002, T + 38 * S), false);
  assert.equal(find(ng, 200, 7001, T + 60 * S), false);
  assert.equal(find(ng, 200, 7002, T + 90 * S), true);
});

test('one pangti said again and again never ends the hold', () => {
  const ng = fresh();
  raise(ng, 'ardas', T);
  for (let i = 0; i < 40; i += 1) {
    assert.equal(find(ng, 200, 7001, T + (30 + i * 4) * S), false);
  }
});

test('a Shabad from the middle of the Ardas can come back; the one before the Ardas is kept apart', () => {
  let ng = fresh();
  A.holdRaised(ng, 50, ['x'], false);
  assert.deepEqual([ng.before, ng.beforeLines], [50, ['x']]);
  raise(ng, 'ardas', T);
  ng = lock(ng, 200, T + 70 * S);
  A.holdRaised(ng, 200, ['y'], true);
  assert.deepEqual([ng.before, ng.beforeLines, ng.probation], [null, [], null]);
});

test('the slide never comes back over a Shabad after the closing Jaikara', () => {
  const ng = fresh();
  raise(ng, 'ardas', T);
  const at = T + 170 * S;
  ng.probation = A.startProbation(ng, 200, at);
  ng.sm = voice(at, 6);
  assert.equal(A.ardasGoesOn(ng, at + A.ARDAS_BACK_MS), true);
  ng.simran.callAt = at + 5 * S;
  assert.equal(A.ardasGoesOn(ng, at + A.ARDAS_BACK_MS), false);
});

test('without a verse ID the same Shabad found again later counts', () => {
  const ng = fresh();
  raise(ng, 'ardas', T);
  assert.equal(find(ng, 100, null, T + 30 * S), false);
  assert.equal(find(ng, 100, null, T + 32 * S), false);
  assert.equal(find(ng, 100, null, T + 35 * S), true);
});

test('after the closing Jaikara the first Shabad found is shown at once; an early Fateh is not it', () => {
  const ng = fresh();
  raise(ng, 'ardas', T);
  ng.simran.callAt = T + 50 * S;
  assert.equal(A.ardasEnded(ng), false);
  assert.equal(find(ng, 300, 9001, T + 60 * S), false);
  ng.simran.callAt = T + A.ARDAS_CALL_MS;
  assert.equal(find(ng, 300, 9001, T + 130 * S), true);
});

test('hold, lock, hold again, Jaikara, Hukamnama: the Hukamnama is still shown at once', () => {
  let ng = fresh();
  raise(ng, 'ardas', T);
  [7001, 7002, 7003].forEach((v, i) => find(ng, 200, v, T + (60 + i * 5) * S));
  ng = lock(ng, 200, T + 70 * S);
  assert.equal(ng.ardasAt, T, 'the start of the Ardas is kept by the lock');
  assert.equal(ng.probation.kind, 'ardas');
  raise(ng, 'ardas', T + 85 * S); // the slide comes back, or the Ardas is recognised again
  assert.equal(ng.ardasAt, T, 'the same Ardas');
  ng.simran.callAt = T + 180 * S;
  assert.equal(A.ardasEnded(ng), true);
  assert.equal(find(ng, 300, 9001, T + 190 * S), true);
});

test('the next Ardas starts afresh, after a closing Jaikara or much later', () => {
  const ng = fresh();
  raise(ng, 'ardas', T);
  ng.hold = null;
  ng.simran.callAt = T + 180 * S;
  raise(ng, 'ardas', T + 300 * S);
  assert.equal(ng.ardasAt, T + 300 * S);
  assert.equal(A.ardasEnded(ng), false);
  ng.hold = null;
  raise(ng, 'ardas', T + 300 * S + A.ARDAS_SAME_MS);
  assert.equal(ng.ardasAt, T + 300 * S + A.ARDAS_SAME_MS);
});

test('a Hukamnama read on after the Jaikara is not taken for the Ardas going on', () => {
  let ng = fresh();
  raise(ng, 'ardas', T);
  ng.simran.callAt = T + 180 * S;
  ng = lock(ng, 300, T + 190 * S);
  assert.equal(ng.probation.kind, 'talk');
  assert.equal(ng.recentKind, 'ardas');
  A.probationPassed(ng);
  assert.deepEqual([ng.probation, ng.talkRecent, ng.recentKind], [null, null, null]);
});

test('...also when the screen moved to another Shabad during the probation', () => {
  let ng = fresh();
  raise(ng, 'ardas', T);
  ng.simran.callAt = T + 180 * S;
  ng = lock(ng, 300, T + 190 * S);
  ng.probation = A.moveProbation(ng.probation, 301, T + 200 * S);
  assert.equal(ng.probation.shabadId, 301);
  assert.equal(ng.probation.until, T + 200 * S + A.PROBATION_MS);
  A.probationPassed(ng);
  assert.equal(ng.recentKind, null);
});

test('a Shabad read on after katha keeps the katha memory, as before', () => {
  let ng = fresh();
  raise(ng, 'talk', T);
  ng = lock(ng, 300, T + 30 * S);
  A.probationPassed(ng);
  assert.equal(ng.recentKind, 'talk');
  assert.equal(ng.talkRecent, T + 30 * S);
});

test('the first fix of the follower is not a move, wherever it is', () => {
  const ng = fresh();
  raise(ng, 'ardas', T);
  const p = A.startProbation(ng, 200, T);
  A.noteNextMove(p, null, 1, T + 5 * S);
  A.noteNextMove(p, undefined, 1, T + 5 * S);
  A.noteNextMove(p, 1, 1, T + 6 * S);
  A.noteNextMove(p, 1, 4, T + 7 * S);
  A.noteNextMove(p, 4, 1, T + 7 * S);
  assert.deepEqual(p.next, { n: 0, t: T });
  A.noteNextMove(p, 1, 2, T + 10 * S);
  A.noteNextMove(p, 2, 4, T + 15 * S); // one pangti missed
  assert.equal(A.ardasReadOn(p), false);
  A.noteNextMove(p, 4, 5, T + 20 * S);
  assert.equal(p.next.n, 3);
  assert.equal(A.ardasReadOn(p), true);
  A.noteNextMove(null, 1, 2, T); // nothing on probation
});

test('the slide comes back when the Ardas is heard going on, not while the Shabad is read', () => {
  const ng = fresh();
  raise(ng, 'ardas', T);
  ng.probation = A.startProbation(ng, 200, T);
  const now = T + A.ARDAS_BACK_MS;
  ng.sm = voice(T, 6);
  ng.hops = [{ t: now - S, fit: false }];
  assert.equal(A.ardasGoesOn(ng, now - S), false, 'too soon');
  assert.equal(A.ardasGoesOn(ng, now), true);
  ng.hops = [{ t: now - S, fit: true }];
  assert.equal(A.ardasGoesOn(ng, now), false, 'the Shabad on screen is what is heard');
  ng.hops = [];
  ng.sm = voice(T, 6, true);
  assert.equal(A.ardasGoesOn(ng, now), false, 'singing');
  ng.sm = voice(T, 6).map((x) => ({ ...x, voice: false }));
  assert.equal(A.ardasGoesOn(ng, now), false, 'nobody speaks');
  ng.sm = voice(T, 3);
  assert.equal(A.ardasGoesOn(ng, now), false, 'too little heard');
  assert.equal(A.ardasCheckOver(ng.probation, T + A.ARDAS_CHECK_MS - 1), false);
  assert.equal(A.ardasCheckOver(ng.probation, T + A.ARDAS_CHECK_MS), true);
});
