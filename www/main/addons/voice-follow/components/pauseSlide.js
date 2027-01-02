// The Waheguru slide in the pauses of a diwan (no app state; unit-tested in pauseSlide.test.js).

// Is anyone singing or speaking? The speech model writes Waheguru for instruments alone too, so a few
// seconds of tabla and harmonium between two pangtis look like Simran to it. The speech-music
// classifier tells them apart: its voice score over the last VOICE_N windows (about 8 s). Under loud
// instruments a real voice scores low as well, so the bar is low: 98 in 100 windows of sung Simran
// pass it (28 recordings), 14 in 100 of instruments alone.
const VOICE_N = 4;
const VOICE_W = 12000; // those windows must be from the last this much
const VOICE_MIN = 0.016;
// sm: the classifier windows, { t, v: speech + singing }. Too few of them (no classifier, a slow
// computer): unknown, so true, and the slide works as it does without this.
function voiceHeard(sm, now) {
  const w = sm.filter((x) => now - x.t <= VOICE_W).slice(-VOICE_N);
  if (w.length < VOICE_N) return true;
  // the geometric mean: one loud moment does not stand for 8 s of singing
  const mean = Math.exp(w.reduce((a, x) => a + Math.log((x.v || 0) + 0.001), 0) / w.length);
  return mean >= VOICE_MIN;
}

// Gear menu > "Waheguru slide in pauses": seconds the last pangti stays before the slide covers it.
// 0 = the slide goes up as soon as Autopilot decides so, PAUSE_NEVER = the pangti stays.
const PAUSE_NEVER = -1;
const PAUSE_PICKS = [0, 30, PAUSE_NEVER];
// (Settings saved by an older version do not have it, and the file can hold anything: then 0.)
const pausePick = (v) => (PAUSE_PICKS.includes(v) ? v : 0);

// The pangti has stayed since keptSince: is it time for the slide?
const pauseOver = (pick, keptSince, now) =>
  pausePick(pick) !== PAUSE_NEVER && now - keptSince >= pausePick(pick) * 1000;

// Another Shabad keeps winning the comparison with the kept one: it is being sung (the caller also
// needs singing: a pangti quoted in katha is not). Not in the first seconds: most such checks are over by
// then, with the new Shabad on the screen or the old one sung on.
const OTHER_WINS = 2;
const OTHER_MS = 10000;
const otherSung = (wins, keptSince, now) => wins >= OTHER_WINS && now - keptSince >= OTHER_MS;

module.exports = { voiceHeard, pausePick, pauseOver, otherSung, PAUSE_PICKS, PAUSE_NEVER };
