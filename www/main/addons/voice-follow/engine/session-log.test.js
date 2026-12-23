// Every logged decision reaches the listener (the tester build's uploaded log). Run: node --test <this file>
const { it } = require('node:test');
const assert = require('node:assert');
const Module = require('module');

// session-log only needs the folder from model-manager.
const os = require('os');
const orig = Module._load;
Module._load = function load(req, ...a) {
  if (req === './model-manager') return { modelDir: () => os.tmpdir() };
  return orig.call(this, req, ...a);
};
const sessionLog = require('./session-log');

it('the listener gets each event with its fields', () => {
  const got = [];
  sessionLog.onEvent((type, fields) => got.push({ type, ...fields }));
  sessionLog.logEvent('hold_block', { shabadId: 3000, kind: 'talk' });
  assert.deepStrictEqual(got, [{ type: 'hold_block', shabadId: 3000, kind: 'talk' }]);
});

it('a listener that throws never stops the log', () => {
  sessionLog.onEvent(() => {
    throw new Error('x');
  });
  assert.doesNotThrow(() => sessionLog.logEvent('seeking', {}));
});
