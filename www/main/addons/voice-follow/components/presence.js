// Is the sevadaar still watching while Khalis Autopilot follows?
//
// Any use of the computer (mouse, keys) or of a Sync controller shows somebody is there. After a long time
// without any, the Autopilot pane asks "Still following along?" (PresenceCheck.jsx). No answer never stops
// Autopilot: the sangat would be left with an old pangti, while Autopilot can still correct itself. The
// question only becomes easier to see, and a new Shabad needs a little more evidence, until somebody answers.
// Once it asks, moving the mouse is not an answer: it does not show that anybody looked at the pangti. The
// two buttons are, and so is the sevadaar changing what is on screen.
// CommonJS and without a timer of its own, so node --test can load it (presence.test.js).
const MINUTE = 60000;
const ASK_AFTER_MS = 20 * MINUTE;
const AKHAND_ASK_AFTER_MS = 60 * MINUTE; // an Akhand Paath goes on through the night
const NOTICE_AFTER_MS = 3 * MINUTE; // no answer: easier to see; as long again: it shakes now and then
// Winning decodes a new Shabad needs on top of the usual ones while nobody answers.
const UNWATCHED_EXTRA_WINS = 1;

// onOutcome(how, seconds since it asked): 'yes' | 'fix' | 'change' | 'ignored' | 'stopped'. 'ignored' comes
// once, when the question becomes easier to see; a late answer still follows it.
function createPresence({
  askAfterMs = ASK_AFTER_MS,
  akhandAskAfterMs = AKHAND_ASK_AFTER_MS,
  noticeAfterMs = NOTICE_AFTER_MS,
  onOutcome = () => {},
  now = Date.now,
} = {}) {
  let state = ''; // '' (somebody is there) | 'ask' | 'unanswered' | 'urgent'
  let usedAt = now();
  let askedAt = 0;
  const outcome = (how) => onOutcome(how, Math.round((now() - askedAt) / 1000));
  const clear = (how) => {
    if (state) outcome(how);
    state = '';
    usedAt = now();
  };
  return {
    state: () => state,
    // Start or Stop was pressed.
    begin: () => clear('stopped'),
    end: () => clear('stopped'),
    used: () => {
      usedAt = now();
    },
    usedWithin: (ms) => now() - usedAt <= ms,
    answer: (how) => clear(how),
    // Called every few seconds. canAsk: there is a followed pangti on screen to ask about.
    tick({ akhand = false, canAsk = true } = {}) {
      if (!state && canAsk && now() - usedAt >= (akhand ? akhandAskAfterMs : askAfterMs)) {
        state = 'ask';
        askedAt = now();
      } else if (state === 'ask' && now() - askedAt >= noticeAfterMs) {
        state = 'unanswered';
        outcome('ignored');
      } else if (state === 'unanswered' && now() - askedAt >= noticeAfterMs * 2) {
        state = 'urgent';
      }
      return state;
    },
    extraWins: () => (state === 'unanswered' || state === 'urgent' ? UNWATCHED_EXTRA_WINS : 0),
  };
}

module.exports = { createPresence, ASK_AFTER_MS, AKHAND_ASK_AFTER_MS, NOTICE_AFTER_MS };
