// Who has asked for a recording (tester builds). A session records from the first ask until both
// are off, then uploads:
//   autopilot - Start in the Voice Autopilot tab: an engine drives the screen (A/B)
//   search    - Record on the Search tab: the sevadaar drives, both engines listen (A/B/C)
const on = { autopilot: false, search: false, since: null };
const listeners = new Set();

function set(by, value) {
  if (on[by] === !!value) return;
  on[by] = !!value;
  // When this recording began, for the time shown beside it.
  on.since = on.autopilot || on.search ? on.since || Date.now() : null;
  const now = { ...on };
  listeners.forEach((f) => f(now));
}

const state = () => ({ ...on });

// f(state) on every change; returns the unsubscribe function.
function subscribe(f) {
  listeners.add(f);
  return () => listeners.delete(f);
}

module.exports = { set, state, subscribe };
