// The Ardas / talk hold as the rest of the app sees it (holdDetector.js decides it): its kind for
// the panel, and the "search afresh" signal for every model (a hold began, or singing is back).
// events.jsonl records each change when a session is recording.
const bus = require('./bus');

let kind = null; // 'ardas' | 'talk' | null
const listeners = new Set(); // f(kind)
const searchers = new Set(); // f(why)

function set(k) {
  const next = k === 'ardas' || k === 'talk' ? k : null;
  if (next === kind) return;
  kind = next;
  bus.note({ type: 'hold', kind });
  listeners.forEach((f) => f(kind));
}

// Every model searches afresh (the one driving and any listening).
function search(why) {
  bus.note({ type: 'hold_search', why });
  searchers.forEach((f) => f(why));
}

const active = () => kind;
function subscribe(f) {
  listeners.add(f);
  return () => listeners.delete(f);
}
function onSearch(f) {
  searchers.add(f);
  return () => searchers.delete(f);
}

module.exports = { set, search, active, subscribe, onSearch };
