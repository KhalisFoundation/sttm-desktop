// node --test: someone speaking over a Shabad (spoken.js).
const test = require('node:test');
const assert = require('node:assert');
const {
  spokenAtLock,
  spokenNow,
  spokenOn,
  spokenOver,
  spokenSlide,
  kathaMove,
  kathaRead,
  kathaBack,
} = require('./spoken');

// P = plainly spoken, m = singing or music, . = neither; one classifier window every 2 s, the last at NOW
const NOW = 100000;
const heard = (s, at = NOW) =>
  Array.from(s, (c, i) => ({
    t: at - (s.length - 1 - i) * 2000,
    plain: c === 'P',
    sung: c === 'm',
  }));

test('speaking: five of the last six windows are plainly spoken', () => {
  assert.equal(spokenNow(heard('mmmPPPPPP'), NOW), true);
  assert.equal(spokenNow(heard('mmPPP.PP'), NOW), true);
  assert.equal(spokenNow(heard('PPPmPPmP'), NOW), false);
  assert.equal(spokenNow(heard('PPPPP'), NOW), false, 'too little heard yet');
  assert.equal(spokenNow(heard('PPPPPP', NOW - 6000), NOW), false, 'nothing heard for a while');
  assert.equal(spokenNow([], NOW), false);
});

test('the slide that is up stays on less, and speaking is over only when none of it is left', () => {
  assert.equal(spokenOn(heard('mmPmPP'), NOW), true);
  assert.equal(spokenOn(heard('PPmmmPP'), NOW), false);
  assert.equal(spokenOver(heard('PPmmm.mmmmmmmmmmm'), NOW), true);
  assert.equal(spokenOver(heard('mmmmmmmmmmPmmmmmm'), NOW), false);
  assert.equal(spokenOver([], NOW), false, 'nothing known');
  assert.equal(spokenOver(heard('mmmmmmmmmm'), NOW), false, 'less than 28 s heard');
});

test('speaking is over on a slow computer too, with fewer and longer windows', () => {
  const slow = (s, every) =>
    Array.from(s, (c, i) => ({ t: NOW - (s.length - 1 - i) * every, plain: c === 'P' }));
  assert.equal(spokenOver(slow('mmmmmmmmmmmm', 3000), NOW), true);
  assert.equal(spokenOver(slow('mmmmmmmm', 4500), NOW), true);
  assert.equal(spokenOver(slow('mmmmmmmPmmmm', 3000), NOW), false);
  assert.equal(spokenOver(slow('mmm', 15000), NOW), false, 'too little known');
});

test('the slide goes up only when the Shabad has not been heard, and not just after it was found', () => {
  const sm = heard('PPPPPP');
  const up = (heardAgo, lockedAgo) =>
    spokenSlide(sm, NOW, { heardAt: NOW - heardAgo, lockedAt: NOW - lockedAgo });
  assert.equal(up(9000, 60000), true);
  assert.equal(up(3000, 60000), false, 'a Hukamnama read aloud fits its Shabad');
  assert.equal(up(9000, 10000), false);
});

test('a pangti said in the katha: the slide comes back when it is over, not while it is heard or sung', () => {
  assert.equal(kathaBack(heard('PPPPPP'), NOW, NOW - 6000), true);
  assert.equal(kathaBack(heard('PPPPPP'), NOW, NOW - 2000), false, 'still heard');
  assert.equal(kathaBack(heard('PPmmmmm'), NOW, NOW - 6000), false, 'someone sings');
  assert.equal(kathaBack(heard('PPPPPP'), NOW, NOW - 6000, true), false, 'a Bani may be read');
  assert.equal(kathaBack(heard('PPPPPP'), NOW, NOW - 13000, true), true);
});

test('the Shabad read on, move after move, is not a pangti quoted', () => {
  let katha = { moves: 0 };
  katha = kathaMove(kathaMove(katha));
  assert.equal(kathaRead(katha), false, 'two pangtis said together');
  assert.equal(kathaRead(kathaMove(katha)), true);
});

test('a Shabad opened while someone speaks: whose it is decides what comes next', () => {
  const sm = heard('PPPPPP');
  const auto = { manual: false, same: false };
  const found = { moves: 0, found: true };
  const chosen = { spokenSkip: true, chosen: { moves: 0 }, katha: null };
  const picked = spokenAtLock({ sm, katha: { moves: 1 } }, NOW, { manual: true, same: false });
  assert.deepEqual(picked, chosen, 'the sevadaar picked it: it stays');
  assert.deepEqual(
    spokenAtLock({ sm, ...chosen }, NOW, auto),
    { spokenSkip: false, chosen: null, katha: found },
    'another Shabad in place of theirs: the slide may come back',
  );
  assert.deepEqual(spokenAtLock({ sm, ...chosen }, NOW, { manual: false, same: true }), chosen);
  assert.deepEqual(spokenAtLock({ sm, katha: { moves: 2 } }, NOW, auto).katha, found);
  const sung = spokenAtLock({ sm: heard('mmmmmm'), ...chosen }, NOW, auto);
  assert.deepEqual(sung, { spokenSkip: false, chosen: null, katha: null }, 'kirtan began');
});
