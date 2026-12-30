const test = require('node:test');
const assert = require('node:assert/strict');
const { levelFor, accessFor, waitlistUrlFor, requestUrlFor, runsHere } = require('./access');

const autopilot = {
  open: ['US', 'CA'],
  signIn: ['*'],
  waitlist: ['IN-PB'],
  waitlistUrl: 'https://example.org/waitlist',
};
const at = (country, region, rules = autopilot) =>
  levelFor({ country, region, autopilot: rules }, 'win32', 'x64');

test('each place gets its own level', () => {
  assert.equal(at('US'), 'open');
  assert.equal(at('ca'), 'open');
  assert.equal(at('GB'), 'signIn');
  assert.equal(at('IN', 'IN-PB'), 'waitlist');
  assert.equal(at('IN', 'IN-DL'), 'signIn');
});

test('a region counts before its country, and the stricter level wins a tie', () => {
  assert.equal(at('US', 'US-CA', { ...autopilot, waitlist: ['US-CA'] }), 'waitlist');
  assert.equal(at('IN', 'IN-PB', { open: ['IN-PB'], waitlist: ['IN'] }), 'open');
  assert.equal(at('US', '', { open: ['US'], waitlist: ['US'] }), 'waitlist');
});

test('an unknown place gets only the "everywhere else" level', () => {
  assert.equal(at(undefined), 'signIn');
  assert.equal(at(undefined, undefined, { open: ['US'] }), 'off');
});

test('off until the server lists Autopilot, and off again when it says so', () => {
  assert.equal(levelFor(null, 'win32', 'x64'), 'off');
  assert.equal(levelFor({ country: 'US' }, 'win32', 'x64'), 'off');
  assert.equal(at('US', '', { ...autopilot, disabled: true }), 'off');
  assert.equal(at('US', '', { open: 'US' }), 'off');
  assert.equal(at('FR', '', { open: ['US'] }), 'off');
});

test('off where the speech engine cannot run', () => {
  assert.equal(runsHere('darwin', 'arm64'), true);
  assert.equal(runsHere('darwin', 'x64'), false);
  assert.equal(runsHere('win32', 'x64'), true);
  assert.equal(runsHere('win32', 'ia32'), false);
  assert.equal(levelFor({ country: 'US', autopilot }, 'darwin', 'x64'), 'off');
});

test('signing in opens the sign-in places, and leads to the waitlist in the others', () => {
  assert.equal(accessFor('open', false), 'open');
  assert.equal(accessFor('signIn', false), 'signIn');
  assert.equal(accessFor('signIn', true), 'open');
  assert.equal(accessFor('waitlist', false), 'signIn');
  assert.equal(accessFor('waitlist', true), 'waitlist');
  assert.equal(accessFor('off', true), 'off');
});

test('only a web page is accepted as the waitlist', () => {
  assert.equal(waitlistUrlFor({ autopilot }), 'https://example.org/waitlist');
  assert.equal(waitlistUrlFor({ autopilot: { waitlistUrl: 'file:///c:/x.exe' } }), '');
  assert.equal(waitlistUrlFor(null), '');
});

test('where details are asked, Autopilot opens once they are given', () => {
  assert.equal(at('GB', '', { details: ['*'], approval: ['IN'] }), 'details');
  assert.equal(at('IN', 'IN-PB', { details: ['*'], approval: ['IN'] }), 'approval');
  assert.equal(accessFor('details', false, null), 'details');
  assert.equal(accessFor('details', false, { filled: false }), 'details');
  assert.equal(accessFor('details', false, { filled: true, approved: false }), 'open');
});

test('where approval is needed, the details alone do not open Autopilot', () => {
  assert.equal(accessFor('approval', true, { filled: false, approved: true }), 'details');
  assert.equal(accessFor('approval', true, { filled: true, approved: false }), 'pending');
  assert.equal(accessFor('approval', false, { filled: true, approved: true }), 'open');
  assert.equal(at('IN', '', { details: ['IN'], approval: ['IN'] }), 'approval');
});

test('details are sent only to an https address', () => {
  assert.equal(
    requestUrlFor({ autopilot: { requestUrl: 'https://example.org/r' } }),
    'https://example.org/r',
  );
  assert.equal(requestUrlFor({ autopilot: { requestUrl: 'http://example.org/r' } }), '');
  assert.equal(requestUrlFor({ autopilot: {} }), '');
});
