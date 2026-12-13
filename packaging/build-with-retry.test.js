const test = require('node:test');
const assert = require('node:assert');
const { buildWithRetry, isEjectFault } = require('./build-with-retry');

// The text of the real failure, from the Intel Mac build log.
const EJECT =
  'Exit code: 16. Command failed: hdiutil detach -force -debug /dev/disk2\nhdiutil: couldn\'t eject "disk2" - Resource busy';

const fakeExec = (results) => {
  const calls = [];
  const exec = async (command) => {
    calls.push(command);
    if (!command.startsWith('npm run')) return { stdout: '', stderr: '' };
    const next = results.shift();
    if (next instanceof Error) throw next;
    return next;
  };
  return { exec, calls, builds: () => calls.filter((c) => c.startsWith('npm run')).length };
};
const opts = (exec) => ({ exec, waitMs: 0, log: () => {} });

test('the eject fault is recognised, other failures are not', () => {
  assert.strictEqual(isEjectFault(new Error(EJECT)), true);
  assert.strictEqual(isEjectFault({ message: 'failed', stderr: EJECT }), true);
  assert.strictEqual(isEjectFault(new Error('Code signing failed')), false);
  assert.strictEqual(isEjectFault(new Error('SyntaxError in app.js')), false);
});

test('a build that works runs once', async () => {
  const f = fakeExec([{ stdout: 'ok', stderr: '' }]);
  const out = await buildWithRetry('npm run dist:mac', opts(f.exec));
  assert.strictEqual(out.stdout, 'ok');
  assert.strictEqual(f.builds(), 1);
});

test('an eject fault is retried and the second attempt is used', async () => {
  const f = fakeExec([new Error(EJECT), { stdout: 'ok', stderr: '' }]);
  const out = await buildWithRetry('npm run dist:mac', opts(f.exec));
  assert.strictEqual(out.stdout, 'ok');
  assert.strictEqual(f.builds(), 2);
  assert.ok(f.calls.includes('hdiutil info')); // leftovers looked for before trying again
});

test('gives up after the retries and reports the eject fault', async () => {
  const f = fakeExec([new Error(EJECT), new Error(EJECT), new Error(EJECT)]);
  await assert.rejects(buildWithRetry('npm run dist:mac', opts(f.exec)), /hdiutil/);
  assert.strictEqual(f.builds(), 3);
});

test('any other failure is not retried', async () => {
  const f = fakeExec([new Error('Code signing failed'), { stdout: 'ok', stderr: '' }]);
  await assert.rejects(buildWithRetry('npm run dist:mac', opts(f.exec)), /Code signing/);
  assert.strictEqual(f.builds(), 1);
});

test('a leftover disk image is ejected before the next attempt', async () => {
  const calls = [];
  let builds = 0;
  const exec = async (command) => {
    calls.push(command);
    if (command === 'hdiutil info') {
      return { stdout: '/dev/disk2s1\tApple_HFS\t/Volumes/SikhiToTheMax Data 9.3.3\n', stderr: '' };
    }
    if (command.startsWith('npm run')) {
      builds += 1;
      if (builds === 1) throw new Error(EJECT);
    }
    return { stdout: 'ok', stderr: '' };
  };
  await buildWithRetry('npm run dist:mac', opts(exec));
  assert.ok(calls.includes('hdiutil detach -force "/Volumes/SikhiToTheMax Data 9.3.3"'));
});
