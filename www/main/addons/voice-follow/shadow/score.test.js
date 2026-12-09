// The session scorer rebuilds Autopilot's screen from system.jsonl's partial updates.
// Run with: node --test www/main/addons/voice-follow/shadow/score.test.js
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');

const { scoreTimelines } = require('./score');

// Words heard every second from 0 to `to`.
const heard = (to) => Array.from({ length: to }, (_, t) => ({ t, letters: 20, level: 0.1 }));

describe('score.js system timeline', () => {
  it('a Shabad opened after a Bani is scored as that Shabad, not the Bani', () => {
    // bus.system() writes only the update: the Shabad line carries no `bani: null`.
    const system = [
      { t: 0, bani: 10, shabadId: null, verseId: 39314 },
      { t: 100, shabadId: 739, verseId: 10436 },
      { t: 130, verseId: 10437 },
    ];
    const human = [
      { t: 0, bani: 10, shabadId: null, verseId: 39314 },
      { t: 100, shabadId: 739, verseId: 10436 },
      { t: 130, shabadId: 739, verseId: 10439 }, // a different line of the same Shabad
    ];
    const r = scoreTimelines({ human, system, activity: heard(200), events: [] });
    const after = r.runs.filter((x) => x.fromS >= 100);
    assert.ok(after.length > 0);
    after.forEach((x) => assert.equal(x.system, 'shabad:739'));
    assert.equal(r.score.wrong, 0);
  });

  it('a Bani opened after a Shabad replaces it', () => {
    const system = [
      { t: 0, shabadId: 739, verseId: 10436 },
      { t: 50, bani: 10, verseId: 39314 },
    ];
    const human = [
      { t: 0, shabadId: 739, verseId: 10436 },
      { t: 50, bani: 10, shabadId: null, verseId: 39314 },
    ];
    const r = scoreTimelines({ human, system, activity: heard(100), events: [] });
    r.runs.filter((x) => x.fromS >= 50).forEach((x) => assert.equal(x.system, 'bani:10'));
  });
});
