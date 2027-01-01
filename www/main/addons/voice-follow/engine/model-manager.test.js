// The first Start's download of every large file (model-manager.js, ensureAll).
const test = require('node:test');
const assert = require('node:assert/strict');
const { ensureAll, pendingMb, onDownload, downloading } = require('./model-manager');

const item = (key, bytes, done, required = false) => ({
  key,
  source: { url: 'https://example.invalid/file', bytes, sha256: 'x' },
  dest: `/nowhere/${key}`,
  required,
  done,
});

test('what is still to download counts only the files not here yet', () => {
  assert.equal(pendingMb([item('full', 266e6, false, true), item('light', 71e6, false)]), 337);
  assert.equal(pendingMb([item('full', 266e6, true, true), item('classifier', 16e6, false)]), 16);
  assert.equal(pendingMb([item('full', 266e6, true, true), null]), 0);
});

test('with every file here nothing is downloaded and nothing is shown', async () => {
  const shown = [];
  const off = onDownload((p) => shown.push(p));
  await ensureAll([item('full', 266e6, true, true), null, item('classifier', 16e6, true)]);
  off();
  assert.deepEqual(shown, []);
  assert.equal(downloading(), null);
});
