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
};

function compare(now, before) {
  return Object.keys(METRICS)
    .filter((name) => name in now)
    .map((name) => {
      const { label, unit, better, allow } = METRICS[name];
      const gain = (better === 'up' ? 1 : -1) * (now[name] - before[name]);
      let result = 'same';
      if (!Number.isFinite(gain) || gain < -allow - 1e-9) result = 'worse';
      else if (gain > 1e-9) result = 'better';
      else if (gain < -1e-9) result = 'slightly worse, allowed';
      return { name, label, unit, before: before[name], now: now[name], result };
    });
}

function main() {
  const [clip, out, update] = process.argv.slice(2);
  const key = JSON.parse(fs.readFileSync(path.join(__dirname, 'clips', `${clip}.json`), 'utf8'));
  const file = path.join(__dirname, 'baseline.json');
  const baseline = JSON.parse(fs.readFileSync(file, 'utf8'));
  const now = score(JSON.parse(fs.readFileSync(out, 'utf8')), key);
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
    `### Voice Autopilot on a known recording: ${key.name}`,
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
