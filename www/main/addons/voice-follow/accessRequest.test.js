const test = require('node:test');
const assert = require('node:assert/strict');
const {
  detailsOf,
  checkDetails,
  requestState,
  needsSending,
  bodyFor,
  sameDetails,
  editRequest,
  afterReply,
} = require('./accessRequest');

const good = {
  gurdwara: 'Gurdwara Sahib Example',
  email: 'sevadaar@example.org',
  phone: '+1 555 010 0199',
};

const { gurdwara } = good;
const old = { gurdwara, sevadaar: 'A Sevadaar', contact: good.phone, id: 'a', filledAt: 1 };

test('the Gurdwara Sahib is needed, and an email or a phone number', () => {
  assert.deepEqual(checkDetails(good).wrong, []);
  assert.deepEqual(checkDetails({}).wrong, ['gurdwara', 'contact']);
  assert.deepEqual(checkDetails(null).wrong, ['gurdwara', 'contact']);
  assert.deepEqual(checkDetails({ ...good, email: ' ' }).wrong, []);
  assert.deepEqual(checkDetails({ ...good, phone: '' }).wrong, []);
  assert.deepEqual(checkDetails({ ...good, email: '', phone: '' }).wrong, ['contact']);
});

test('an email or phone number that is given must look like one', () => {
  const phone = (value) => checkDetails({ ...good, phone: value }).wrong;
  assert.deepEqual(phone('(555) 010-0199'), []);
  assert.deepEqual(phone('98765 43210'), []);
  ['12345', 'call me', '1234567890123456', good.email].forEach((value) =>
    assert.deepEqual(phone(value), ['phone']),
  );
  assert.deepEqual(checkDetails({ ...good, email: 'sevadaar@example' }).wrong, ['email']);
});

test('details saved by an earlier version are kept: its contact is the phone number or the email', () => {
  assert.deepEqual(detailsOf(null), { gurdwara: '', email: '', phone: '' });
  assert.deepEqual(detailsOf(old), { gurdwara, email: '', phone: good.phone });
  assert.deepEqual(detailsOf({ ...old, contact: good.email }), {
    gurdwara,
    email: good.email,
    phone: '',
  });
  assert.equal(requestState(old).filled, true);
  assert.equal(editRequest(old, detailsOf(old)), old);
  const edited = editRequest(old, { gurdwara, email: good.email, phone: '' });
  assert.equal('contact' in edited, false);
  assert.deepEqual(detailsOf(edited), { gurdwara, email: good.email, phone: '' });
  const body = bodyFor(old, null, '1');
  assert.deepEqual(
    [body.phone, body.contact, body.sevadaar],
    [good.phone, good.phone, 'A Sevadaar'],
  );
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

test('edited details are sent once more as the same request, and an approval stays', () => {
  const saved = { ...good, id: 'a', filledAt: 1, sentAt: 2, approved: true };
  const edited = editRequest(saved, { ...good, gurdwara: 'Another Gurdwara Sahib' });
  assert.equal(edited.id, 'a');
  assert.equal(edited.gurdwara, 'Another Gurdwara Sahib');
  assert.deepEqual(requestState(edited), { filled: true, sent: false, approved: true });
  ['open', 'details', 'approval'].forEach((level) =>
    assert.equal(needsSending(edited, level), true),
  );
  const replied = afterReply(edited, null, 5);
  assert.deepEqual(requestState(replied), { filled: true, sent: true, approved: true });
  assert.equal(needsSending(replied, 'approval'), false);
});

test('details saved without a change are not sent again', () => {
  const saved = { ...good, id: 'a', filledAt: 1, sentAt: 2 };
  assert.equal(editRequest(saved, { ...good }), saved);
  assert.equal(sameDetails(saved, { ...good, phone: '98765 43210' }), false);
  assert.equal(sameDetails(null, good), false);
});

test('the request carries the details, the place and the app version, nothing else', () => {
  const body = bodyFor(
    { ...good, id: 'a', filledAt: 1 },
    { country: 'IN', region: 'IN-PB', autopilot: {} },
    '9.3.3',
  );
  assert.deepEqual(body, {
    id: 'a',
    ...good,
    contact: good.phone,
    sevadaar: '',
    country: 'IN',
    region: 'IN-PB',
    version: '9.3.3',
  });
});
