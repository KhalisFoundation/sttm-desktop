// The details a sevadaar gives the first time the Autopilot tab is opened: the Gurdwara Sahib, an email
// and a phone number (one of the two is enough). Asked once per computer where the level is 'open' (the
// default), 'details' or 'approval'. Autopilot starts once they are given, with or without internet;
// where it is 'approval' it opens once we approve the request (rules: access.js).
//
// The app holds no key. The details go by https to the address the server names (`requestUrl`), as
//   POST { id, gurdwara, email, phone, contact, sevadaar, country, region, version }
// (`contact` is the phone number, or else the email; `sevadaar` is the name an earlier version asked for)
// and the server answers { "approved": true | false }. Until approved, the same request is sent again at
// each check (same `id`), which is how an approval reaches the computer. Details edited later are sent
// once more under the same `id`, and an approval already given stays.
const MAX = { gurdwara: 120, email: 120, phone: 40 };

const text = (value) => (typeof value === 'string' ? value.trim().replace(/\s+/g, ' ') : '');

const isEmail = (value) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value);
const isPhone = (value) => {
  const digits = value.replace(/\D/g, '').length;
  return /^[+(\d][\d\s().-]*$/.test(value) && digits >= 7 && digits <= 15;
};

// The details of a saved request. An earlier version kept one `contact`, a phone number or an email.
const detailsOf = (saved) => {
  const { gurdwara = '', email = '', phone = '', contact = '' } = saved || {};
  if (email || phone || !contact) return { gurdwara, email, phone };
  return isEmail(contact)
    ? { gurdwara, email: contact, phone }
    : { gurdwara, email, phone: contact };
};

// { details, wrong }: the details as they will be kept, and the names of the fields still to fix
// ('contact': neither an email nor a phone number was given).
const checkDetails = (given) => {
  const details = {
    gurdwara: text(given && given.gurdwara).slice(0, MAX.gurdwara),
    email: text(given && given.email).slice(0, MAX.email),
    phone: text(given && given.phone).slice(0, MAX.phone),
  };
  const wrong = [];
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

// Send now? Once where the details alone open Autopilot; again at each check while approval is awaited.
const needsSending = (saved, level) => {
  if (!saved || !saved.filledAt) return false;
  if (!saved.sentAt) return true;
  return level === 'approval' && !saved.approved;
};

const bodyFor = (saved, place, version) => {
  const details = detailsOf(saved);
  return {
    id: saved.id,
    ...details,
    contact: details.phone || details.email,
    sevadaar: saved.sevadaar || '',
    country: (place && place.country) || null,
    region: (place && place.region) || null,
    version: version || null,
  };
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
const afterReply = (saved, reply, now) => ({
  ...saved,
  sentAt: saved.sentAt || now,
  approved: saved.approved === true || !!(reply && reply.approved === true),
});

module.exports = {
  detailsOf,
  checkDetails,
  requestState,
  needsSending,
  bodyFor,
  sameDetails,
  editRequest,
  afterReply,
};
