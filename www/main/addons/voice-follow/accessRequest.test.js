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
  createSender,
} = require('./accessRequest');

const good = {
  sevadaar: 'A Sevadaar',
  gurdwara: 'Gurdwara Sahib Example',
  email: 'sevadaar@example.org',
  phone: '+1 555 010 0199',
};

const { sevadaar, gurdwara } = good;
const named = `${gurdwara} (${sevadaar})`; // the name as it is sent
const old = { gurdwara, sevadaar, contact: good.phone, id: 'a', filledAt: 1 };

test('the sevadaar’s name and the Gurdwara Sahib are needed, and an email or a phone number', () => {
  assert.deepEqual(checkDetails(good).wrong, []);
  assert.deepEqual(checkDetails({}).wrong, ['sevadaar', 'gurdwara', 'contact']);
  assert.deepEqual(checkDetails(null).wrong, ['sevadaar', 'gurdwara', 'contact']);
  assert.deepEqual(checkDetails({ ...good, sevadaar: ' ' }).wrong, ['sevadaar']);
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
  assert.deepEqual(detailsOf(null), { sevadaar: '', gurdwara: '', email: '', phone: '' });
  assert.deepEqual(detailsOf(old), { sevadaar, gurdwara, email: '', phone: good.phone });
  assert.deepEqual(detailsOf({ ...old, contact: good.email }), {
    sevadaar,
    gurdwara,
    email: good.email,
    phone: '',
  });
  assert.equal(requestState(old).filled, true);
  assert.equal(editRequest(old, detailsOf(old)), old);
  const edited = editRequest(old, { sevadaar, gurdwara, email: good.email, phone: '' });
  assert.equal('contact' in edited, false);
  assert.deepEqual(detailsOf(edited), { sevadaar, gurdwara, email: good.email, phone: '' });
  const body = bodyFor(old, 'open', '1');
  assert.deepEqual([body.name, body.email, body.phone], [named, '', good.phone]);
  assert.equal(bodyFor({ ...old, sevadaar: '' }, 'open', '1').name, gurdwara); // saved before the name was asked
});

test('details are kept trimmed and within length', () => {
  const { details } = checkDetails({ ...good, gurdwara: `  Gurdwara   Sahib ${'x'.repeat(300)}` });
  assert.equal(details.gurdwara.startsWith('Gurdwara Sahib x'), true);
  assert.equal(details.gurdwara.length, 120);
});

test('sent once for a version of the app, and at each check while approval is awaited', () => {
  const saved = { ...good, id: 'a', filledAt: 1 };
  const sent = { ...saved, sentAt: 2, sentVersion: '1' };
  assert.equal(needsSending(null, 'details', '1'), false);
  assert.equal(needsSending({ ...good }, 'details', '1'), false); // never submitted
  assert.equal(needsSending(saved, 'details', '1'), true);
  assert.equal(needsSending(saved, 'open', '1'), true); // given offline: sent later
  assert.equal(needsSending(sent, 'open', '1'), false);
  assert.equal(needsSending(sent, 'details', '1'), false);
  assert.equal(needsSending(sent, 'open', '2'), true); // the app was updated
  assert.equal(needsSending({ ...saved, sentAt: 2 }, 'open', '1'), true); // kept by an earlier version
  assert.equal(needsSending(sent, 'approval', '1'), true);
  assert.equal(needsSending({ ...sent, approved: true }, 'approval', '1'), false);
});

test('only the server saying approved makes a request approved', () => {
  const saved = { ...good, id: 'a', filledAt: 1 };
  const approved = (reply) => afterReply(saved, reply, 5, '1').approved;
  assert.deepEqual(requestState(null), { filled: false, sent: false, approved: false });
  assert.deepEqual(requestState(afterReply(saved, null, 5, '1')), {
    filled: true,
    sent: true,
    approved: false,
  });
  assert.equal(approved({ data: { approved: 'yes' } }), false);
  assert.equal(approved({ approved: true }), false);
  assert.equal(approved({ data: { approved: true } }), true);
  assert.equal(afterReply({ ...saved, sentAt: 2 }, {}, 5, '1').sentAt, 2);
});

test('edited details are sent once more as the same request, and an approval stays', () => {
  const saved = { ...good, id: 'a', filledAt: 1, sentAt: 2, sentVersion: '1', approved: true };
  const edited = editRequest(saved, { ...good, gurdwara: 'Another Gurdwara Sahib' });
  assert.equal(edited.id, 'a');
  assert.equal(edited.gurdwara, 'Another Gurdwara Sahib');
  assert.deepEqual(requestState(edited), { filled: true, sent: false, approved: true });
  ['open', 'details', 'approval'].forEach((level) =>
    assert.equal(needsSending(edited, level, '1'), true),
  );
  const replied = afterReply(edited, { data: { approved: false } }, 5, '1');
  assert.deepEqual(requestState(replied), { filled: true, sent: true, approved: true });
  assert.equal(needsSending(replied, 'approval', '1'), false);
});

test('details saved without a change are not sent again', () => {
  const saved = { ...good, id: 'a', filledAt: 1, sentAt: 2 };
  assert.equal(editRequest(saved, { ...good }), saved);
  assert.equal(sameDetails(saved, { ...good, phone: '98765 43210' }), false);
  assert.equal(sameDetails(null, good), false);
});

test('the request carries the details, the app version, and approved unless it is on request', () => {
  const saved = { ...good, id: 'a', filledAt: 1 };
  assert.deepEqual(bodyFor(saved, 'open', '9.3.3'), {
    name: named,
    email: good.email,
    phone: good.phone,
    approved: true,
    releaseVersion: '9.3.3',
  });
  assert.equal(bodyFor(saved, 'details', '1').approved, true);
  assert.equal(bodyFor(saved, 'approval', '1').approved, false);
});

// A computer with a saved request, and a server whose answers the test gives itself.
const computer = (saved, { level = 'open', version = '1' } = {}) => {
  const at = { saved, level, sent: [], changes: 0 };
  const waiting = [];
  at.send = createSender({
    read: () => at.saved,
    write: (next) => {
      at.saved = next;
    },
    level: () => at.level,
    version,
    put: (id, body) => {
      at.sent.push({ id, ...body });
      return new Promise((resolve, reject) => {
        waiting.push({ resolve, reject });
      });
    },
    newId: () => 'new',
    onChange: () => {
      at.changes += 1;
    },
  });
  const settle = () =>
    new Promise((resolve) => {
      setImmediate(resolve);
    });
  at.answer = async (approved = true) => {
    waiting.shift().resolve({ data: { approved } });
    await settle();
  };
  at.fail = async () => {
    waiting.shift().reject(new Error('offline'));
    await settle();
  };
  return at;
};
const first = { ...good, id: 'a', filledAt: 1 };

test('sender: the first save goes once, an update of the app once more', async () => {
  const at = computer(first);
  at.send();
  await at.answer();
  await at.send();
  assert.equal(at.sent.length, 1);
  assert.equal(at.changes, 1);
  assert.equal(at.saved.sentVersion, '1');

  const updated = computer(at.saved, { version: '2' });
  updated.send();
  await updated.answer();
  await updated.send();
  assert.deepEqual(
    updated.sent.map(({ id, releaseVersion }) => [id, releaseVersion]),
    [['a', '2']],
  );
});

test('sender: details kept by an earlier version go once, with an id if they had none', async () => {
  const at = computer({ ...old, id: undefined, sentAt: 2 });
  at.send();
  assert.equal(at.saved.id, 'new');
  await at.answer();
  await at.send();
  assert.equal(at.sent.length, 1);
  assert.deepEqual([at.sent[0].id, at.sent[0].phone], ['new', good.phone]);
});

test('sender: an edit made while one is on its way is not lost, nor marked as sent', async () => {
  const at = computer(first);
  at.send();
  at.saved = editRequest(at.saved, { ...good, gurdwara: 'Another' });
  const done = at.send();
  assert.equal(at.sent.length, 1); // one at a time
  await at.answer();
  assert.equal(requestState(at.saved).sent, false);
  assert.deepEqual(
    at.sent.map(({ name }) => name),
    [named, `Another (${sevadaar})`],
  );
  await at.answer();
  await done;
  assert.equal(requestState(at.saved).sent, true);
  assert.equal(at.sent.length, 2);
});

test('sender: an edit made while a send is failing is tried at once', async () => {
  const at = computer(first);
  at.send();
  at.saved = editRequest(at.saved, { ...good, gurdwara: 'Another' });
  at.send();
  await at.fail();
  await at.answer();
  assert.equal(at.sent[1].name, `Another (${sevadaar})`);
  assert.equal(requestState(at.saved).sent, true);
});

test('sender: what failed stays saved and goes at the next check', async () => {
  const at = computer(first);
  const done = at.send();
  await at.fail();
  await done; // a failure is not an error for the caller
  assert.deepEqual(at.saved, first);
  at.send();
  await at.answer();
  assert.equal(at.sent.length, 2);
  assert.equal(requestState(at.saved).sent, true);
});

test('sender: on request it asks at each check until approved', async () => {
  const at = computer(first, { level: 'approval' });
  at.send();
  await at.answer(false);
  assert.deepEqual(requestState(at.saved), { filled: true, sent: true, approved: false });
  at.send();
  await at.answer(true);
  await at.send();
  assert.equal(at.sent.length, 2);
  assert.equal(at.sent[0].approved, false);
  assert.equal(at.saved.approved, true);
});
