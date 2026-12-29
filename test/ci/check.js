// Compares a replay (test/ci/replay.js) with the numbers this recording is known to give.
//
//   node test/ci/check.js <clip name> <out.json>            fails when a number got worse
//   node test/ci/check.js <clip name> <out.json> --update   writes the new numbers to baseline.json
//
// The replay gives the same numbers every time, so the small allowances below are not for noise: they
// let a change through that moves a pangti by a moment, and stop one that anybody would notice.
/* eslint-disable no-console */
const fs = require('fs');
const path = require('path');
const { score } = require('./score');

const METRICS = {
  rightShabadPct: { label: 'Right Shabad on screen', unit: '%', better: 'up', allow: 1 },
  wrongShabadS: { label: 'Wrong Shabad on screen', unit: ' s', better: 'down', allow: 1 },
  blankS: { label: 'Nothing or Waheguru on screen', unit: ' s', better: 'down', allow: 2 },
  slowestFindS: { label: 'Slowest Shabad to come up', unit: ' s', better: 'down', allow: 2 },
  rightPangtiPct: { label: 'Right pangti on screen', unit: '%', better: 'up', allow: 1 },
  pangtiLateS: { label: 'Pangti comes up after', unit: ' s', better: 'down', allow: 0.3 },
  // Ardas, katha, announcements
  holdAfterS: { label: 'Waheguru slide up after', unit: ' s', better: 'down', allow: 3 },
  openedInTalkS: { label: 'A new Shabad opened during it', unit: ' s', better: 'down', allow: 1 },
  // read Paath: minus is before the pangti is started
  nextPangtiS: { label: 'Next pangti comes up', unit: ' s', better: 'near', allow: 0.3 },
};

function compare(now, before) {
  return Object.keys(METRICS)
    .filter((name) => name in now)
    .map((name) => {
      const { label, unit, better, allow } = METRICS[name];
      const change = now[name] - before[name];
      // near: neither later nor sooner than the setting promises
      const gain = better === 'near' ? -Math.abs(change) : (better === 'up' ? 1 : -1) * change;
      let result = 'same';
      if (now[name] === null || !Number.isFinite(gain) || gain < -allow - 1e-9) result = 'worse';
      else if (gain > 1e-9) result = 'better';
      else if (gain < -1e-9) result = 'slightly worse, allowed';
      return { name, label, unit, before: before[name], now: now[name], result };
    });
}

function main() {
  const [clip, out, update] = process.argv.slice(2);
  // paath-8: the recording paath with the next pangti speed at 8
  const recording = clip.replace(/-\d$/, '');
  const key = JSON.parse(
    fs.readFileSync(path.join(__dirname, 'clips', `${recording}.json`), 'utf8'),
  );
  const file = path.join(__dirname, 'baseline.json');
  const baseline = JSON.parse(fs.readFileSync(file, 'utf8'));
  const replay = JSON.parse(fs.readFileSync(out, 'utf8'));
  const now = score(replay, key);
  if (update === '--update') {
    baseline[clip] = now;
    fs.writeFileSync(file, `${JSON.stringify(baseline, null, 2)}\n`);
    console.log(`${clip}: ${JSON.stringify(now)}`);
    return;
  }
  const rows = compare(now, baseline[clip] || {});
  const worse = rows.filter((r) => r.result === 'worse');
  const better = rows.filter((r) => r.result === 'better');
  const show = (r, v) => (v === undefined ? 'none yet' : `${v}${r.unit}`);
  const text = [
    `### Voice Autopilot on a known recording: ${key.name}${
      clip === recording ? '' : `, next pangti speed ${clip.slice(-1)}`
    }`,
    '',
    '| | Before | This change | |',
    '|---|---|---|---|',
    ...rows.map(
      (r) =>
        `| ${r.label} | ${show(r, r.before)} | ${show(r, r.now)} | ${
          r.result === 'worse' ? '**worse**' : r.result
        } |`,
    ),
    '',
  ];
  if (!worse.length && better.length) {
    text.push(
      'Better than before. To keep it that way, put these numbers in `test/ci/baseline.json`:',
      '',
      '```json',
      `"${clip}": ${JSON.stringify(now)}`,
      '```',
      '',
    );
  }
  console.log(text.join('\n'));
  if (worse.length) {
    // what was on screen, by ID, to see where it went wrong
    console.log(
      `Now: ${JSON.stringify(now)}\nOn screen, second by second (IDs from the database):`,
    );
    replay.events.forEach((e) => {
      const what = [e.shabadId, e.verseId, e.kind, e.visible].filter((x) => x != null);
      console.log(`  ${e.t.toFixed(1)}  ${e.type}  ${what.join('  ')}`);
    });
  }
  if (process.env.GITHUB_STEP_SUMMARY) {
    fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${text.join('\n')}\n`);
  }
  if (worse.length) {
    console.error(`Worse than before: ${worse.map((r) => r.label).join(', ')}`);
    process.exitCode = 1;
  }
}

module.exports = { compare };
if (require.main === module) main();
