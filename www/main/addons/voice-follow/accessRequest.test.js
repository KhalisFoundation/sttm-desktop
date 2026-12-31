const test = require('node:test');
const assert = require('node:assert/strict');
const {
  checkDetails,
  requestState,
  needsSending,
  bodyFor,
  afterReply,
} = require('./accessRequest');

const good = {
  gurdwara: 'Gurdwara Sahib Example',
  sevadaar: 'A Sevadaar',
  contact: '+1 555 010 0199',
};

test('all three details are needed', () => {
  assert.deepEqual(checkDetails(good).wrong, []);
  assert.deepEqual(checkDetails({}).wrong, ['gurdwara', 'sevadaar', 'contact']);
  assert.deepEqual(checkDetails(null).wrong, ['gurdwara', 'sevadaar', 'contact']);
  assert.deepEqual(checkDetails({ ...good, sevadaar: ' ' }).wrong, ['sevadaar']);
});

test('the contact is a phone number or an email', () => {
  const contact = (value) => !checkDetails({ ...good, contact: value }).wrong.length;
  assert.equal(contact('(555) 010-0199'), true);
  assert.equal(contact('98765 43210'), true);
  assert.equal(contact('sevadaar@example.org'), true);
  assert.equal(contact('12345'), false);
  assert.equal(contact('call me'), false);
  assert.equal(contact('sevadaar@example'), false);
  assert.equal(contact('1234567890123456'), false);
});

test('details are kept trimmed and within length', () => {
  const { details } = checkDetails({ ...good, gurdwara: `  Gurdwara   Sahib ${'x'.repeat(300)}` });
  assert.equal(details.gurdwara.startsWith('Gurdwara Sahib x'), true);
  assert.equal(details.gurdwara.length, 120);
});

test('sent once where details open Autopilot, again at each check while approval is awaited', () => {
  const saved = { ...good, id: 'a', filledAt: 1 };
  assert.equal(needsSending(null, 'details'), false);
  assert.equal(needsSending(saved, 'details'), true);
  assert.equal(needsSending({ ...saved, sentAt: 2 }, 'details'), false);
  assert.equal(needsSending(saved, 'open'), true); // given offline: sent later
  assert.equal(needsSending({ ...saved, sentAt: 2 }, 'open'), false);
  assert.equal(needsSending({ ...saved, sentAt: 2 }, 'approval'), true);
  assert.equal(needsSending({ ...saved, sentAt: 2, approved: true }, 'approval'), false);
});

test('only the server saying approved makes a request approved', () => {
  const saved = { ...good, id: 'a', filledAt: 1 };
  assert.deepEqual(requestState(null), { filled: false, sent: false, approved: false });
  assert.deepEqual(requestState(afterReply(saved, null, 5)), {
    filled: true,
    sent: true,
    approved: false,
  });
  assert.equal(afterReply(saved, { approved: 'yes' }, 5).approved, false);
  assert.equal(afterReply(saved, { approved: true }, 5).approved, true);
  assert.equal(afterReply({ ...saved, sentAt: 2 }, {}, 5).sentAt, 2);
});

test('the request carries the details, the place and the app version, nothing else', () => {
  const body = bodyFor(
    { ...good, id: 'a', filledAt: 1 },
    { country: 'IN', region: 'IN-PB', autopilot: {} },
    '9.3.3',
  );
  assert.deepEqual(body, { id: 'a', ...good, country: 'IN', region: 'IN-PB', version: '9.3.3' });
});
