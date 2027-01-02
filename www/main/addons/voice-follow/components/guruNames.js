// Guru Sahibaan's names said or sung with Dhan (Dhan Guru Nanak Dev Ji, Dhan Dhan Sri Guru Granth Sahib
// Ji): the slide of that name goes up, as the Dhan Guru buttons put it up (no app state; unit-tested in
// guruNames.test.js). Which slide: the place of the name in slidedb.js, dhanguruStrings.
// Everything here reads what the speech model heard, never a pangti: it loses letters and vowel signs, so
// the patterns allow for that. A name alone is not enough (ਨਾਨਕ is in most Shabads): it needs ਗੁਰੂ before
// it, and Dhan said with it or the name said over and over. Few pangtis have those words; while such a Shabad is on screen
// VoiceFollow.jsx puts no slide up.
const { NAME_VERSES } = require('./guruNameVerses');

const S = '\\s*';
const DHAN = `ਧ${S}[ੰਂੱ]?${S}ਨ${S}[ੁਿੂ]?`;
const GURU = `ਗ${S}[ੁੂੋ]?${S}ਰ${S}[ੁੂ]?`;
const SAHIB = `ਸ${S}ਾ?${S}ਹ?${S}ਿ?${S}ਬ`;
const JI = `[ਜਚ]${S}[ੀਿ]`;
const SINGH = `ਸ${S}ਿ?${S}[ੰਂ]?${S}[ਘਗਹ]`;
const DEV = `ਦ${S}[ੇੈ]${S}ਵ?`;
// In the order of slidedb.js: [the name, what may follow it].
const NAMES_HEARD = [
  [`ਨ${S}ਾ${S}[ਨਲ]${S}ਕ${S}ੁ?`, DEV],
  [`ਅ${S}[ੰਂ]?${S}ਗ${S}ਦ${S}ੁ?`, DEV],
  [`ਅ${S}ਮ${S}ਰ${S}ਦ${S}ਾ?${S}ਸ${S}ੁ?`, SAHIB],
  [`ਰ${S}ਾ${S}ਮ${S}ਦ${S}ਾ?${S}ਸ${S}ੁ?`, SAHIB],
  [`ਅ${S}ਰ${S}[ਜਝ]${S}ੁ?${S}ਨ${S}ੁ?`, DEV],
  // ਹਰਿ is often heard as ਹਰੂ, ਹੂ or ਰੂ after ਗੁਰੂ, and ਸਿੰਘ after the name
  [
    `(?:ਹ${S}ਰ${S}[ਿੁੂ]?|ਹ${S}[ਿੁੂ]|ਰ${S}[ਿੁੂ])${S}ਗ${S}[ੋੁ]*${S}ਬ${S}ਿ?${S}[ੰਂ]?${S}ਦ(?:${S}${SINGH})?`,
    SAHIB,
  ],
  // ਹਰਿ ਰਾਇ is often heard with one ਰ; then ਇ, or ਸਾਹਿਬ, has to follow
  [
    `ਹ${S}ਰ${S}ਿ?${S}(?:ਰ${S}ਾ${S}[ਇਏਯ]|ਰ?${S}ਾ${S}(?:[ਇਏਯ]|(?=(?:ਸ${S}[ਾਿ]?${S}ਹ?${S}ਿ?${S})?ਬ)))`,
    SAHIB,
  ],
  [`ਹ${S}ਰ${S}ਿ?${S}ਕ${S}(?:੍${S}ਰ|ਰ)?${S}ਿ?${S}[ਸ\\u0a36]${S}਼?${S}ਨ`, SAHIB],
  [`ਤ${S}ੇ${S}(?:ਗ${S}਼?|\u0a5a)${S}(?:ਬ|ਭ)${S}ਹ?${S}ਾ?${S}ਦ?${S}[ੁੂ]?${S}ਰ?`, SAHIB],
  [`ਗ${S}[ੋੁ]*${S}ਬ${S}ਿ?${S}[ੰਂ]?${S}ਦ${S}${SINGH}`, SAHIB],
  [`ਗ${S}(?:੍${S}ਰ|ਰ)${S}[ੰਂ]?${S}[ਥਤ]`, SAHIB],
];
const SIRI = `(?:ਸ${S}(?:੍${S}ਰ|ਿ${S}ਰ|ਰ)${S}ੀ${S}|ਸ${S}ਤ${S}[ਿੁ]?${S})?`;
// Dhan (once or twice), ਸ੍ਰੀ or not, ਗੁਰੂ, the name; or ਗੁਰੂ, the name and what follows it.
const WITH_DHAN = NAMES_HEARD.map(
  ([name, after]) =>
    new RegExp(
      `(?:^|[\\s])${DHAN}${S}(?:${DHAN}${S})?${SIRI}${GURU}${S}${name}(?:${S}${after})*(?:${S}${JI})?`,
      'g',
    ),
);
// (Guru Tegh Bahadur Ji's and Guru Gobind Singh Ji's names are two words: enough without what follows.)
const TWO_WORDS = [8, 9];
const WITH_TITLE = NAMES_HEARD.map(
  ([name, after], i) =>
    new RegExp(
      `${GURU}${S}${name}${S}(?:${after}${S})${TWO_WORDS.includes(i) ? '*' : '+'}(?:${JI})?`,
      'g',
    ),
);
const DHAN_HEARD = new RegExp(`(?:^|\\s)${DHAN}(?=\\s|$|ਗ)`);

const NAME_W = 12000; // what was heard over this window
const NAME_MIN = 2; // transcripts with the name...
const NAME_SPAN_MS = 1000; // ...this far apart: two looks at the sound, not one
const DHAN_W = 12000; // Dhan heard within this long
const NAME_LONG_MS = 6000; // said again and again: one mention is in the transcripts for about 4 s
const NAME_DHUN_MS = 9000; // ...longer than one mention can be: sung over and over
const NAME_KEEP_MS = 4000; // the name goes on being heard this long after its last transcript
const NAME_LIST_MS = 8000; // the panel's list keeps the name this long after it was last heard
const NAME_OVER_MS = 10000; // no name for this long: it is over
const NAME_BY_WAHEGURU_MS = 3000; // Waheguru in a row is what is sung now, once no name for this long

const lastAt = (re, text) => {
  let at = -1;
  let m;
  const r = new RegExp(re.source, 'g');
  for (m = r.exec(text); m; m = r.exec(text)) {
    at = m.index + m[0].length;
    if (!m[0].length) break;
  }
  return at;
};

const timesIn = (re, text) => (text.match(re) || []).length; // heard text only

// The name heard in this transcript: { guru: its place in dhanguruStrings, dhan: Dhan is heard, times: how
// often the name is heard, said: how often with Dhan right before it }, or null. With more than one name, the last.
function nameIn(text) {
  const t = String(text || '');
  let best = null;
  NAMES_HEARD.forEach((_, guru) => {
    const a = lastAt(WITH_DHAN[guru], t);
    const b = lastAt(WITH_TITLE[guru], t);
    const at = Math.max(a, b);
    if (at >= 0 && (!best || at > best.at)) best = { guru, at };
  });
  if (!best) return null;
  const { guru } = best;
  const said = timesIn(WITH_DHAN[guru], t);
  const times = Math.max(said, timesIn(WITH_TITLE[guru], t));
  return { guru, dhan: DHAN_HEARD.test(t), times, said };
}

// The heard text without the names and Dhan: what else was heard. Heard text only.
const besideName = (text) =>
  WITH_DHAN.concat(WITH_TITLE).reduce(
    (t, re) => t.replace(re, ' '), // satkar-ok: heard side only (model output)
    String(text || ''),
  );

const createGuruNames = () => ({ heard: [], said: null, harAt: 0, dhanAt: 0, at: 0 });

function noteNames(s, now, text) {
  const t = String(text || '');
  if (DHAN_HEARD.test(t)) s.dhanAt = now; // eslint-disable-line no-param-reassign
  const n = nameIn(t);
  if (n) {
    // Guru Hargobind Sahib Ji's name is often heard without its ਹਰਿ, as Guru Gobind Singh Ji's: while it was
    // heard as it is a moment ago, it is still that name.
    if (n.guru === 5)
      s.harAt = now; // eslint-disable-line no-param-reassign
    else if (n.guru !== 9)
      s.harAt = 0; // eslint-disable-line no-param-reassign
    else if (s.harAt && now - s.harAt <= NAME_W) n.guru = 5;
    s.heard.push({ t: now, ...n });
    s.at = now; // eslint-disable-line no-param-reassign
  }
  while (s.heard.length && now - s.heard[0].t > NAME_W) s.heard.shift();
}

// The same from the sound (engine/name-sound.js), which says when each name was said: names is
// [{ guru, fits, dhan, from, to }], from and to in seconds ago, fits how well each of the names fits that
// sound, heard in the last windowS seconds. Each window tells again what the one before told.
const SOUND_FIT = 0.6; // how much of a name's letters have to be heard
const SURE_BY = 0.4; // a name that fits this much better than any other is that name
const SAME_MS = 700; // said once, and told in two windows
const EDGE_MS = 2500; // at the start of a window a name may be there only in part
const best = (fits) => fits.indexOf(Math.max(...fits));
function noteSaid(s, now, names, windowS) {
  const before = s.said || [];
  const told = names.map(({ dhan, from, to, fits }) => {
    const m = { dhan, from: now - from * 1000, to: now - to * 1000, seen: 1, sure: false, fits };
    const was = before.find((x) => Math.abs(x.to - m.to) <= SAME_MS);
    if (was) {
      m.fits = fits.map((f, i) => (f + was.fits[i]) / 2);
      m.dhan = dhan || was.dhan;
      m.seen = was.seen + 1;
      m.sure = was.sure && was.heard === best(m.fits);
    }
    m.heard = best(m.fits);
    const next = Math.max(...m.fits.filter((_, i) => i !== m.heard));
    m.sure = m.sure || m.fits[m.heard] - next >= SURE_BY;
    return m;
  });
  const said = told.filter((m) => m.fits[m.heard] >= SOUND_FIT);
  const since = now - windowS * 1000 + EDGE_MS;
  const all = before
    .filter((x) => x.to < since && !said.some((m) => m.from <= x.to))
    .concat(said)
    .filter((x) => now - x.to <= 2 * NAME_W);
  // Two names can sound much alike (Guru Amar Das Ji's and Guru Ram Das Ji's): it is another name than the
  // one before only when that is sure, or heard twice in a row.
  const whose = (m, prev) => {
    if (!prev || m.from - prev.to > NAME_OVER_MS) return m.guru == null ? m.heard : m.guru;
    return m.sure || prev.heard === m.heard ? m.heard : prev.guru;
  };
  for (let i = 0; i < all.length; i += 1) all[i].guru = whose(all[i], all[i - 1]);
  s.said = all; // eslint-disable-line no-param-reassign
  const last = all[all.length - 1];
  if (last) s.at = Math.max(s.at, last.to); // eslint-disable-line no-param-reassign
}
const SOUND_KEEP_MS = 8000; // the name goes on being said this long after its last end
const IN_A_ROW_MS = 1500; // from the end of one name to ਗੁਰੂ of the next: said one after another
const RECITED_MS = 4000; // the same, each with Dhan
// The same name three times, one within SOUND_KEEP_MS of the other, up to now: a jaap of it, also a slow one.
function nameJaap(s, now, guru) {
  const said = (s.said || []).filter((x) => x.seen > 1).slice(-3);
  return (
    said.length === 3 &&
    now - said[2].to <= SOUND_KEEP_MS &&
    said.every((x, i) => x.guru === guru && (i === 0 || x.from - said[i - 1].to <= SOUND_KEEP_MS))
  );
}
// Someone speaking: is the name what is said, and not only in passing (a sakhi)? A slow jaap of it: the last
// three names said are this one, each with Dhan, or the last four.
const PASSING_MS = 10000; // the name's slide stays this long with the name only said in passing
function nameKept(s, now, guru) {
  const said = (s.said || []).filter((x) => x.seen > 1);
  const four = said.slice(-4);
  return (
    nameJaap(s, now, guru) &&
    (said.slice(-3).every((x) => x.dhan) ||
      (four.length === 4 && four[0].guru === guru && four[1].from - four[0].to <= SOUND_KEEP_MS))
  );
}
// Whose name is said now, from the sound. Sung: with Dhan, or twice in a row, or three times in NAME_W,
// or as a slow jaap (nameJaap).
// Spoken: only one after another, as katha and announcements say a name in passing.
function saidNow(s, now, speaking) {
  const said = s.said.filter((x) => x.seen > 1);
  const last = said[said.length - 1];
  if (!last || now - last.to > SOUND_KEEP_MS) return null;
  const same = said.filter((x) => x.guru === last.guru && last.to - x.to <= NAME_W);
  const dhan = same.some((x) => x.dhan);
  const before = said[said.length - 2];
  const gap = before ? last.from - before.to : Infinity;
  const again = said.some(
    (x, i) =>
      i > 0 && same.includes(x) && x.from - said[i - 1].to <= (x.dhan ? RECITED_MS : IN_A_ROW_MS),
  );
  // Spoken with no Dhan, two names can be one after another in a sakhi: then three.
  const third = said[said.length - 3];
  const row = !!third && before.from - third.to <= IN_A_ROW_MS;
  if (speaking && !dhan && before && before.guru !== last.guru && !row) return null;
  if (again || gap <= (last.dhan ? RECITED_MS : IN_A_ROW_MS)) return last.guru;
  return !speaking && (dhan || same.length > 2 || nameJaap(s, now, last.guru)) ? last.guru : null;
}

// The name heard last, either way.
const lastName = (s) => {
  const from = s.said || s.heard;
  return from[from.length - 1];
};
const nameHeardLast = (s) => (lastName(s) ? lastName(s).guru : null);
const lastAgo = (s, now) => {
  const last = lastName(s);
  return last ? now - (s.said ? last.to : last.t) : Infinity;
};

// Whose name is said now: its place in dhanguruStrings, or null. Two transcripts NAME_SPAN_MS apart; or
// NAME_LONG_MS of it when someone is speaking (katha and announcements say the names in passing), unless the
// names are what is being said: Dhan with the name more than once, or with one name after another, or the
// name three times in one transcript (Dhan is not always heard). With no
// Dhan: only sung over and over, as a dhun (ਗੁਰੂ, the name and its title): NAME_LONG_MS of it and more than
// once in a transcript, or NAME_DHUN_MS of it.
function guruNow(s, now, speaking = false) {
  if (s.said) return saidNow(s, now, speaking);
  const last = s.heard[s.heard.length - 1];
  if (!last || now - last.t > NAME_KEEP_MS) return null;
  const same = s.heard.filter((x) => x.guru === last.guru && now - x.t <= NAME_W);
  const dhan = !!s.dhanAt && now - s.dhanAt <= DHAN_W;
  const recited =
    same.some((x) => x.said > 1 || x.times > 2) ||
    (last.said && s.heard.some((x) => x.said && x.guru !== last.guru && now - x.t <= NAME_W));
  if (!dhan && speaking && !recited) return null;
  let span = speaking && !recited ? NAME_LONG_MS : NAME_SPAN_MS;
  if (!dhan && !recited) span = same.some((x) => x.times > 1) ? NAME_LONG_MS : NAME_DHUN_MS;
  return same.length >= NAME_MIN && last.t - same[0].t >= span ? last.guru : null;
}

// The name the panel lists as what may come next: heard with Dhan, or more than once. Sooner than guruNow
// (the slide), so the sevadaar sees it coming, and also where no slide goes up by itself. Display only.
function guruListed(s, now) {
  if (s.said) {
    const name = lastName(s);
    if (!name || now - name.to > NAME_LIST_MS) return null;
    const times = s.said.filter((x) => x.guru === name.guru && now - x.to <= NAME_W);
    return times.length > 1 || name.dhan ? name.guru : null;
  }
  const last = s.heard[s.heard.length - 1];
  if (!last || now - last.t > NAME_LIST_MS) return null;
  const dhan = !!s.dhanAt && now - s.dhanAt <= DHAN_W;
  const same = s.heard.filter((x) => x.guru === last.guru && now - x.t <= NAME_W);
  return dhan || same.length >= NAME_MIN ? last.guru : null;
}
// The sevadaar put the name up from that list: it stays as long as one just heard.
function namePicked(s, now) {
  s.at = now; // eslint-disable-line no-param-reassign
}

const namesOver = (s, now) => now - s.at >= NAME_OVER_MS;
// Waheguru is sung in a row after the name: the Waheguru slide's turn.
const wahegurusTurn = (s, now) => now - s.at >= NAME_BY_WAHEGURU_MS;

// The pangtis that have a Guru Sahib's name, as the matcher hears it: a name heard while one of them is on
// screen, or is what was found, may be that pangti.
// Has one of these pangtis a Guru Sahib's name, or (guru) this one's?
const hasGuruName = (verseIds, guru = null) =>
  (verseIds || []).some((id) =>
    guru == null ? NAME_VERSES.has(id) : (NAME_VERSES.get(id) || []).includes(guru),
  );
// May the name heard last be this pangti's own? Only when it is the same Guru Sahib's.
const nameOfVerse = (s, verseId) => {
  const last = lastName(s);
  return NAME_VERSES.has(verseId) && (!last || NAME_VERSES.get(verseId).includes(last.guru));
};
// The name heard now is in this pangti: the name alone does not say that it is the pangti.
const isNameOfVerse = (s, now, verseId) =>
  lastAgo(s, now) <= SOUND_KEEP_MS && nameOfVerse(s, verseId);

// Is this the text Autopilot's own slide has now (guru: whose name, or null for Waheguru)? The same words as
// an announcement (the Dhan Guru buttons), another name, or Waheguru over the name are the sevadaar's slide.
const isOurText = (slideStrings, { text, isAnnouncement, guru }) =>
  !isAnnouncement &&
  text === (guru == null ? slideStrings.waheguru : slideStrings.dhanguruStrings[guru].gurmukhi);

// What Autopilot's slide says while this is the slide's text, for the panel: a Guru Sahib's name, or Waheguru.
const ourSlideSays = (slideStrings, text) =>
  slideStrings.dhanguruStrings.some((x) => x.gurmukhi === text) ? text : slideStrings.waheguru;

// Does this pangti have the same words as what is said: ਗੁਰ with ਧੰਨ or a Guru Sahib's name? While the name is
// said again and again it can match by those words alone. The pangti is only read, as the database has it.
const SAME_WORDS =
  /ਧੰਨ|ਧਨੁ|ਨਾਨਕ|ਅੰਗਦ|ਅਮਰ ?ਦਾਸ|ਰਾਮ ?ਦਾਸ|ਅਰਜਨ|ਅਰਜਣ|ਅਰਜੁਨ|ਅਰਜੁਣ|ਗੋਬਿੰਦ|ਗੁਬਿੰਦ|ਹਰਿ ?ਰਾਇ|ਹਰਿ ?ਕ੍ਰਿਸ|ਤੇਗ|ਗ੍ਰੰਥ/; // as the database spells them
const sharesNameWords = (pangti) => /ਗੁਰ/.test(pangti) && SAME_WORDS.test(pangti);

module.exports = {
  isOurText,
  ourSlideSays,
  nameIn,
  besideName,
  createGuruNames,
  noteNames,
  guruNow,
  guruListed,
  namePicked,
  namesOver,
  wahegurusTurn,
  hasGuruName,
  nameOfVerse,
  isNameOfVerse,
  noteSaid,
  SOUND_FIT,
  nameJaap,
  nameKept,
  PASSING_MS,
  nameHeardLast,
  sharesNameWords,
};
