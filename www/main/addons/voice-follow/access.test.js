const test = require('node:test');
const assert = require('node:assert/strict');
const {
  levelFor,
  accessFor,
  screenFor,
  startsAfterDetails,
  waitlistUrlFor,
  runsHere,
} = require('./access');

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

test('an unknown place gets the "everywhere else" level, else it is open', () => {
  assert.equal(at(undefined), 'signIn');
  assert.equal(at(undefined, undefined, { approval: ['IN'] }), 'open');
});

test('open unless the server lists the place, and off when it says so', () => {
  assert.equal(levelFor(null, 'win32', 'x64'), 'open');
  assert.equal(levelFor({ country: 'US' }, 'win32', 'x64'), 'open');
  assert.equal(levelFor({ country: 'US', autopilot: null }, 'win32', 'x64'), 'open');
  assert.equal(at('US', '', { approval: ['IN'] }), 'open');
  assert.equal(at('IN', '', { approval: ['IN'] }), 'approval');
  assert.equal(at('US', '', { ...autopilot, disabled: true }), 'off');
  assert.equal(at('US', '', { disabled: true }), 'off');
  assert.equal(at('US', '', { approval: 'US' }), 'open'); // not a list: ignored
});

test('off where the speech engine cannot run', () => {
  assert.equal(runsHere('darwin', 'arm64'), true);
  assert.equal(runsHere('darwin', 'x64'), false);
  assert.equal(runsHere('win32', 'x64'), true);
  assert.equal(runsHere('win32', 'ia32'), false);
  assert.equal(levelFor({ country: 'US', autopilot }, 'darwin', 'x64'), 'off');
  assert.equal(levelFor(null, 'win32', 'ia32'), 'off');
});

test('signing in opens the sign-in places, and leads to the waitlist in the others', () => {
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

test('the default level asks for the details once too, and off stays off', () => {
  const level = levelFor(null, 'win32', 'x64'); // no answer: a computer without internet
  assert.equal(accessFor(level, false), 'details');
  assert.equal(accessFor(level, true, { filled: false }), 'details');
  assert.equal(accessFor(level, false, { filled: true, sent: false }), 'open');
  assert.equal(accessFor('off', false, { filled: true }), 'off');
});

test('Autopilot starts by itself after the form only where the details are enough', () => {
  assert.deepEqual(
    ['open', 'details', 'approval', 'signIn', 'waitlist', 'off'].filter(startsAfterDetails),
    ['open', 'details'],
  );
});

test('where approval is needed, the details alone do not open Autopilot', () => {
  assert.equal(accessFor('approval', true, { filled: false, approved: true }), 'details');
  assert.equal(accessFor('approval', true, { filled: true, approved: false }), 'pending');
  assert.equal(accessFor('approval', false, { filled: true, approved: true }), 'open');
  assert.equal(at('IN', '', { details: ['IN'], approval: ['IN'] }), 'approval');
});

test('the welcome comes before the details form, once', () => {
  assert.equal(screenFor('details', false), 'welcome');
  assert.equal(screenFor('details', true), 'gate');
  assert.equal(screenFor('pending', false), 'welcome');
  assert.equal(screenFor('pending', true), 'gate');
  assert.equal(screenFor('open', false), 'welcome');
  assert.equal(screenFor('open', true), 'autopilot');
});

test('where signing in or a waitlist comes first, the welcome waits until Autopilot is open', () => {
  assert.equal(screenFor('signIn', false), 'gate');
  assert.equal(screenFor('waitlist', false), 'gate');
  assert.equal(screenFor('signIn', true), 'gate');
});
