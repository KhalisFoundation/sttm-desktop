// The details a sevadaar gives the first time the Autopilot tab is opened: the Gurdwara Sahib, their
// name, and a phone number (preferred) or an email. Asked once per computer where the level is 'open' (the
// default), 'details' or 'approval'. Autopilot starts once they are given, with or without internet;
// where it is 'approval' it opens once we approve the request (rules: access.js).
//
// The app holds no key. The details go by https to the address the server names (`requestUrl`), as
//   POST { id, gurdwara, sevadaar, contact, country, region, version }
// and the server answers { "approved": true | false }. Until approved, the same request is sent again at
// each check (same `id`), which is how an approval reaches the computer.
const MAX = { gurdwara: 120, sevadaar: 80, contact: 120 };

const text = (value) => (typeof value === 'string' ? value.trim().replace(/\s+/g, ' ') : '');

const isEmail = (value) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value);
const isPhone = (value) => {
  const digits = value.replace(/\D/g, '').length;
  return /^[+(\d][\d\s().-]*$/.test(value) && digits >= 7 && digits <= 15;
};

// { details, wrong }: the details as they will be kept, and the names of the fields still to fix.
const checkDetails = (given) => {
  const details = {
    gurdwara: text(given && given.gurdwara).slice(0, MAX.gurdwara),
    sevadaar: text(given && given.sevadaar).slice(0, MAX.sevadaar),
    contact: text(given && given.contact).slice(0, MAX.contact),
  };
  const wrong = [];
  if (details.gurdwara.length < 2) wrong.push('gurdwara');
  if (details.sevadaar.length < 2) wrong.push('sevadaar');
  if (!isEmail(details.contact) && !isPhone(details.contact)) wrong.push('contact');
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

const bodyFor = (saved, place, version) => ({
  id: saved.id,
  gurdwara: saved.gurdwara,
  sevadaar: saved.sevadaar,
  contact: saved.contact,
  country: (place && place.country) || null,
  region: (place && place.region) || null,
  version: version || null,
});

// The saved request after the server's reply to a send.
const afterReply = (saved, reply, now) => ({
  ...saved,
  sentAt: saved.sentAt || now,
  approved: !!(reply && reply.approved === true),
});

module.exports = { checkDetails, requestState, needsSending, bodyFor, afterReply };
