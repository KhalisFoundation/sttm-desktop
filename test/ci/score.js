// What the sangat saw against what was being sung or read, by ID only: Shabad IDs and pangti
// (verse) IDs from the database, never text.
//
// key: { shabads: [{ ids, start, end }], lines: [{ verseId, start, end }] }, seconds in the recording.
// A part of the recording that the key says nothing about is not counted.
const STEP = 0.1;

// The screen at every step: { shabad, verse, seeking }
function screenAt(events, seconds) {
  const out = [];
  const now = { shabad: null, verse: null, seeking: false };
  let k = 0;
  for (let i = 0; i < Math.round(seconds / STEP); i += 1) {
    while (k < events.length && events[k].t <= i * STEP) {
      const e = events[k];
      if (e.type === 'shabad') {
        now.shabad = String(e.shabadId);
        now.verse = e.verseId || null;
      } else if (e.type === 'verse') now.verse = e.verseId;
      else if (e.type === 'seeking') now.seeking = !!e.visible;
      k += 1;
    }
    out.push({ ...now });
  }
  return out;
}

const round = (x) => Math.round(x * 10) / 10;
const median = (xs) => {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.floor((s.length - 1) / 2)];
};

function score({ seconds, events }, key) {
  const screen = screenAt(events, seconds);
  const steps = ({ start, end }) =>
    screen.slice(Math.round(start / STEP), Math.round(Math.min(end, seconds) / STEP));
  let right = 0;
  let wrong = 0;
  let blank = 0;
  const find = [];
  key.shabads.forEach((row) => {
    const ids = row.ids.map(String);
    const seen = steps(row);
    const isRight = (s) => !s.seeking && ids.includes(s.shabad);
    seen.forEach((s) => {
      if (isRight(s)) right += 1;
      else if (s.seeking || !s.shabad) blank += 1;
      else wrong += 1;
    });
    const at = seen.findIndex(isRight);
    find.push(at < 0 ? row.end - row.start : at * STEP);
  });
  const total = right + wrong + blank;
  const metrics = {
    rightShabadPct: round((100 * right) / total),
    wrongShabadS: round(wrong * STEP),
    blankS: round(blank * STEP),
    // the slowest Shabad to come up, from when it began (or from the start of the recording)
    slowestFindS: round(Math.max(...find)),
  };
  const lines = key.lines || [];
  if (lines.length) {
    let on = 0;
    let all = 0;
    const late = [];
    lines.forEach((line) => {
      const seen = steps(line);
      const at = seen.findIndex((s) => !s.seeking && s.verse === line.verseId);
      all += seen.length;
      on += seen.filter((s) => !s.seeking && s.verse === line.verseId).length;
      if (at >= 0) late.push(at * STEP);
    });
    metrics.rightPangtiPct = round((100 * on) / all);
    metrics.pangtiLateS = round(median(late) || 0);
  }
  return metrics;
}

module.exports = { score };
