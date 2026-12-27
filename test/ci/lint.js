// ESLint, failing only on new errors: the files that had errors before these checks began are in
// lint-known.json with how many. Fixed some? `node test/ci/lint.js --update` lowers the numbers.
/* eslint-disable no-console */
const fs = require('fs');
const path = require('path');
const { ESLint } = require('eslint');

const ROOT = path.resolve(__dirname, '../..');
const KNOWN = path.join(__dirname, 'lint-known.json');

(async () => {
  const eslint = new ESLint({ cwd: ROOT, extensions: ['.js'] });
  // the same files as `npm run test:lint:js`, and these checks
  const results = await eslint.lintFiles(['app.js', 'packaging', 'www/main', 'test/ci']);
  const bad = results.filter((r) => r.errorCount);
  const name = (r) => path.relative(ROOT, r.filePath).split(path.sep).join('/');
  if (process.argv[2] === '--update') {
    const known = Object.fromEntries(bad.map((r) => [name(r), r.errorCount]));
    fs.writeFileSync(KNOWN, `${JSON.stringify(known, null, 2)}\n`);
    return;
  }
  const known = JSON.parse(fs.readFileSync(KNOWN, 'utf8'));
  const worse = bad.filter((r) => r.errorCount > (known[name(r)] || 0));
  worse.forEach((r) => {
    console.log(`${name(r)}: ${r.errorCount} errors, ${known[name(r)] || 0} before`);
    r.messages
      .filter((m) => m.severity === 2)
      .forEach((m) => console.log(`  ${m.line}:${m.column} ${m.message} (${m.ruleId})`));
  });
  console.log(`${results.length} files, ${worse.length} with new errors`);
  process.exitCode = worse.length ? 1 : 0;
})();
