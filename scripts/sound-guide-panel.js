#!/usr/bin/env node
// Copies the "Which one are you?" part of the Voice Autopilot guide, and the "First test" tip under it,
// into www/assets/docs/sound-guide-panel.html for the sound setup panel (MicAdvice.jsx). The panel then
// shows the guide's own words, drawings and buy links, unchanged. Run it again whenever the guide changes:
//   node scripts/sound-guide-panel.js <path to autopilot-guide.html>
// The guide's look is copied in www/src/scss/_voice-follow.scss (.vf-sound-guide).
const fs = require('fs');
const path = require('path');

const OUT = path.join(__dirname, '..', 'www', 'assets', 'docs', 'sound-guide-panel.html');

// The <section> ... </section> block that contains `marker`, taken exactly as written.
const sectionWith = (html, marker) => {
  const at = html.indexOf(marker);
  if (at < 0) throw new Error(`not found in the guide: ${marker}`);
  const start = html.lastIndexOf('<section', at);
  const end = html.indexOf('</section>', at);
  if (start < 0 || end < 0) throw new Error(`no <section> around: ${marker}`);
  return html.slice(start, end + '</section>'.length);
};

const build = (guideHtml) => {
  const paths = sectionWith(guideHtml, 'Which one are you?');
  const tip = sectionWith(guideHtml, '<b>First test:</b>');
  return [
    '<!-- Copied from the Voice Autopilot guide by scripts/sound-guide-panel.js: do not edit here. -->',
    paths,
    tip,
    '',
  ].join('\n');
};

if (require.main === module) {
  const src = process.argv[2];
  if (!src) {
    console.error('usage: node scripts/sound-guide-panel.js <path to autopilot-guide.html>');
    process.exit(1);
  }
  fs.writeFileSync(OUT, build(fs.readFileSync(src, 'utf8')));
  console.log('wrote', path.relative(process.cwd(), OUT));
}

module.exports = { build, sectionWith, OUT };
