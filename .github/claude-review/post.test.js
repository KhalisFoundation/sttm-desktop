const test = require('node:test');
const assert = require('node:assert');
const { decide, body } = require('./post');

const good = {
  review: { verdict: 'approve', summary: 'Fine.', findings: [] },
  checksPassed: true,
  files: ['www/main/viewer/Slide/Slide.jsx'],
  authorCanWrite: true,
  fromFork: false,
};
const approves = (change) => decide({ ...good, ...change }).approve;

test('approves only when everything holds', () => {
  assert.strictEqual(approves({}), true);
  assert.strictEqual(approves({ checksPassed: false }), false);
  assert.strictEqual(approves({ authorCanWrite: false }), false);
  assert.strictEqual(approves({ fromFork: true }), false);
  assert.strictEqual(approves({ files: [] }), false);
  assert.strictEqual(approves({ review: { ...good.review, verdict: 'needs_person' } }), false);
});

test('a blocking finding wins over an approving verdict', () => {
  const findings = [{ file: 'app.js', line: 1, blocking: true, problem: 'x' }];
  assert.strictEqual(approves({ review: { ...good.review, findings } }), false);
});

test('files that decide what runs or what is checked need a person', () => {
  [
    '.github/workflows/continuous-deployment-tests.yml',
    'test/ci/baseline.json',
    'package.json',
    'package-lock.json',
    'packaging/release',
    'www/CLAUDE.md',
  ].forEach((f) => assert.strictEqual(approves({ files: ['app.js', f] }), false, f));
});

test('nothing secret and no working mention is posted', () => {
  const say = (summary) =>
    body({ review: { ...good.review, summary }, decision: decide(good), sha: 'a'.repeat(40) });
  assert.throws(() => say('key sk-ant-abc'), /secret/);
  assert.ok(!/@someone/.test(say('ask @someone')));
});
