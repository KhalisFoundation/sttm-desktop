// The v6 tracker as one object: CtcTracker under PathTracker under SettlingTracker, built from
// the tracker files that ship with the model (ctc_lines.tsv, tokens.txt, banis/*.tsv).
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const { CtcTracker, CtcIndex } = require('./ctc-tracker');
const { PathTracker } = require('./path-tracker');
const { SettlingTracker } = require('./settling');

// dir: ctc_lines.tsv.zlib (raw deflate, as the iPhone app bundles it), tokens.txt, banis/*.tsv.
function loadTracker(dir) {
  const index = new CtcIndex(
    zlib.inflateRawSync(fs.readFileSync(path.join(dir, 'ctc_lines.tsv.zlib'))).toString('utf8'),
  );
  const pieces = fs.readFileSync(path.join(dir, 'tokens.txt'), 'utf8').split('\n').slice(0, 512);
  if (pieces.length !== 512)
    throw new Error(`tokens.txt: expected 512 pieces, got ${pieces.length}`);
  const baniDir = path.join(dir, 'banis');
  const banis = fs
    .readdirSync(baniDir)
    .filter((f) => f.endsWith('.tsv'))
    .sort()
    .map((f) => ({ name: f.slice(0, -4), text: fs.readFileSync(path.join(baniDir, f), 'utf8') }));
  const tracker = new SettlingTracker(new PathTracker(new CtcTracker(index), pieces, banis));
  return { tracker, index, pieces };
}

module.exports = { loadTracker };
