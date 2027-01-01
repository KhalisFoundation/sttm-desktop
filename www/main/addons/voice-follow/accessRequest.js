// The details a sevadaar gives the first time the Autopilot tab is opened: their name, the Gurdwara Sahib,
// an email and a phone number (one of the two is enough). Asked once per computer where the level is 'open' (the
// default), 'details' or 'approval'. Autopilot starts once they are given, with or without internet;
// where it is 'approval' it opens once we approve the request (rules: access.js).
//
// The app holds no key. The details go to the STTM API, which keeps one row for each computer (`id`), as
//   PUT /autopilot-users/<id> { name, email, phone, approved, releaseVersion }
// (`name` is the Gurdwara Sahib with the sevadaar's name after it in brackets: the server has one name)
// and the server answers { "data": { "approved": true | false } }. `approved` is false where the level is
// 'approval'; the server takes it only from the first save. Until approved, the same request is sent again
// at each check, which is how an approval reaches the computer. Edited details and a new version of the
// app are sent once more under the same `id`, and an approval already given stays. What could not be sent
// stays saved and goes at the next check.
const MAX = { sevadaar: 60, gurdwara: 120, email: 120, phone: 40 }; // the server takes no longer phone number

const text = (value) => (typeof value === 'string' ? value.trim().replace(/\s+/g, ' ') : '');

const isEmail = (value) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value);
const isPhone = (value) => {
  const digits = value.replace(/\D/g, '').length;
  return /^[+(\d][\d\s().-]*$/.test(value) && digits >= 7 && digits <= 15;
};

// The details of a saved request. An earlier version kept one `contact`, a phone number or an email.
const detailsOf = (saved) => {
  const { sevadaar = '', gurdwara = '', email = '', phone = '', contact = '' } = saved || {};
  if (email || phone || !contact) return { sevadaar, gurdwara, email, phone };
  return isEmail(contact)
    ? { sevadaar, gurdwara, email: contact, phone }
    : { sevadaar, gurdwara, email, phone: contact };
};

// { details, wrong }: the details as they will be kept, and the names of the fields still to fix
// ('contact': neither an email nor a phone number was given).
const checkDetails = (given) => {
  const details = {
    sevadaar: text(given && given.sevadaar).slice(0, MAX.sevadaar),
    gurdwara: text(given && given.gurdwara).slice(0, MAX.gurdwara),
    email: text(given && given.email).slice(0, MAX.email),
    phone: text(given && given.phone).slice(0, MAX.phone),
  };
  const wrong = [];
  if (details.sevadaar.length < 2) wrong.push('sevadaar');
  if (details.gurdwara.length < 2) wrong.push('gurdwara');
  if (details.email && !isEmail(details.email)) wrong.push('email');
  if (details.phone && !isPhone(details.phone)) wrong.push('phone');
  if (!details.email && !details.phone) wrong.push('contact');
  return { details, wrong };
};

// What the screen needs to know of the saved request.
const requestState = (saved) => ({
  filled: !!(saved && saved.filledAt),
  sent: !!(saved && saved.sentAt),
  approved: !!(saved && saved.approved),
});

// Send now? Once for these details and this version of the app; again at each check while approval is
// awaited. (Details an earlier version kept have no `sentVersion`, so they go once too.)
const needsSending = (saved, level, version) => {
  if (!saved || !saved.filledAt) return false;
  if (!saved.sentAt || saved.sentVersion !== version) return true;
  return level === 'approval' && !saved.approved;
};

const bodyFor = (saved, level, version) => {
  const { sevadaar, gurdwara, email, phone } = detailsOf(saved);
  const name = sevadaar ? `${gurdwara} (${sevadaar})` : gurdwara;
  return { name, email, phone, approved: level !== 'approval', releaseVersion: version };
};

const sameDetails = (a, b) => {
  const [one, other] = [detailsOf(a), detailsOf(b)];
  return Object.keys(MAX).every((name) => one[name] === other[name]);
};

// The saved request with its details edited: the same request, to be sent again if anything changed.
const editRequest = (saved, details) => {
  if (sameDetails(saved, details)) return saved;
  const { contact, ...rest } = saved; // now in `email` or `phone`
  return { ...rest, ...details, sentAt: null };
};

// The saved request after the server's reply to a send.
const afterReply = (saved, reply, now, version) => ({
  ...saved,
  sentAt: saved.sentAt || now,
  sentVersion: version,
  approved: saved.approved === true || !!(reply && reply.data && reply.data.approved === true),
});

// Sends the saved request when it needs sending, one at a time. A call that comes while one is on its way
// is answered by one more look after it, so an edit made meanwhile goes too, and a reply is never taken
// for details it is not about.
//   read(), write(saved)   the request kept on this computer
//   level()                this place's level now (access.js)
//   put(id, body)          sends; resolves to the server's answer, or rejects
//   onChange()             the saved request changed
const createSender = ({ read, write, level, version, put, newId, onChange }) => {
  let running = null;
  let again = false;

  const sendOnce = async () => {
    let saved = read();
    if (!needsSending(saved, level(), version)) return;
    if (!saved.id) {
      saved = { ...saved, id: newId() };
      write(saved);
    }
    let reply;
    try {
      reply = await put(saved.id, bodyFor(saved, level(), version));
    } catch (_) {
      return; // sent at the next check
    }
    const current = read();
    if (!sameDetails(current, saved)) {
      again = true;
      return;
    }
    write(afterReply(current, reply, Date.now(), version));
    onChange();
  };

  const run = async () => {
    do {
      again = false;
      await sendOnce(); // eslint-disable-line no-await-in-loop
    } while (again);
  };

  return () => {
    if (running) {
      again = true;
    } else {
      running = run().finally(() => {
        running = null;
      });
    }
    return running;
  };
};

module.exports = {
  detailsOf,
  checkDetails,
  requestState,
  needsSending,
  bodyFor,
  sameDetails,
  editRequest,
  afterReply,
  createSender,
};
