// Answers the controller page's requests for search results, shabads, banis
// and ceremonies from this computer's database, so the page needs no
// internet. The answers have the shape the BaniDB and SikhiToTheMax APIs
// give, because the page reads them the same way on the website.

import banidb from '../../../banidb';
import { getFilterOption } from '../../../banidb/realm-search';

const anvaad = require('anvaad-js');

const { SEARCH_TYPES, SOURCE_TYPES } = banidb.CONSTS;

// The website's search types that have a different number, or no match, here.
const WEB_SEARCH = { ROMANIZED: 4, ANG: 5, AUTO_DETECT: 8 };
// One page holds every result, so the phone asks once.
const MAX_RESULTS = 100;
// The database's lookups never answer when nothing is found.
const NOT_FOUND_AFTER = 5000;

const found = (lookup) =>
  Promise.race([
    lookup.then((rows) => Array.from(rows || [])),
    new Promise((resolve) => {
      setTimeout(() => resolve([]), NOT_FOUND_AFTER);
    }),
  ]).catch(() => []);

const parse = (json, fallback) => {
  try {
    return JSON.parse(json) || fallback;
  } catch (error) {
    return fallback;
  }
};

const toUnicode = (gurmukhi) => (gurmukhi ? anvaad.unicode(gurmukhi) : null);
const withoutSpaces = (text) => (text ? text.replace(/\s+/g, '') : text);

// A phone's own Gurmukhi keyboard types Unicode. The database keeps Gurmukhi
// in the older letter-for-letter spelling, so a search is put into that first.
const UNICODE_GURMUKHI = /[\u0A00-\u0A7F]/;
const typedInUnicode = (text) => UNICODE_GURMUKHI.test(text);
const fromUnicode = (text) => anvaad.unicode(text, true);

const toTransliteration = (gurmukhi) => {
  if (!gurmukhi) {
    return {};
  }
  const english = anvaad.translit(gurmukhi);
  const hindi = anvaad.translit(gurmukhi, 'devnagri');
  return {
    english,
    hindi,
    en: english,
    hi: hindi,
    ipa: anvaad.translit(gurmukhi, 'ipa'),
    ur: anvaad.translit(gurmukhi, 'shahmukhi'),
  };
};

// Punjabi is stored twice: `pu` in Gurmukhi letters and `puu` in Unicode.
const toTranslation = (stored) => {
  const { pu = {}, puu = {}, ...others } = parse(stored, {});
  const punjabi = {};
  Object.keys(pu).forEach((key) => {
    punjabi[key] = { gurmukhi: pu[key], unicode: puu[key] || toUnicode(pu[key]) };
  });
  return { ...others, pu: punjabi };
};

const toDate = (date) => (date ? date.toISOString().slice(0, 19).replace('T', ' ') : null);

const toText = (gurmukhi) => {
  const unicode = toUnicode(gurmukhi);
  return {
    verse: { gurmukhi, unicode },
    larivaar: { gurmukhi: withoutSpaces(gurmukhi), unicode: withoutSpaces(unicode) },
    transliteration: toTransliteration(gurmukhi),
  };
};

const toVerse = (row) => ({
  verseId: row.ID,
  ...toText(row.Gurmukhi),
  translation: toTranslation(row.Translations),
  pageNo: row.PageNo,
  lineNo: row.LineNo,
  updated: toDate(row.Updated),
  visraam: parse(row.Visraam, {}),
});

// A line written for a bani or ceremony, which is not in any shabad.
const toCustomVerse = (custom) => ({
  verseId: custom.ID,
  ...toText(custom.Gurmukhi),
  translation: { en: { bdb: custom.English }, pu: {} },
  pageNo: null,
  lineNo: null,
  updated: null,
  visraam: {},
});

const toSource = (source, pageNo) => ({
  sourceId: source ? source.SourceID : null,
  gurmukhi: source ? source.SourceGurmukhi : null,
  unicode: source ? toUnicode(source.SourceGurmukhi) : null,
  english: source ? source.SourceEnglish : null,
  pageNo: source ? pageNo : null,
});

const toRaag = (raag) => ({
  raagId: raag ? raag.RaagID : null,
  gurmukhi: raag ? raag.RaagGurmukhi : null,
  unicode: raag ? raag.RaagUnicode : null,
  english: raag ? raag.RaagEnglish : null,
  raagWithPage: raag ? raag.RaagWithPage : null,
});

const toWriter = (writer) => ({
  writerId: writer ? writer.WriterID : null,
  gurmukhi: writer ? writer.WriterGurmukhi : null,
  unicode: null,
  english: writer ? writer.WriterEnglish : null,
});

// Where a shabad, bani or ceremony comes from, read off one of its lines.
const toOrigin = (row) => ({
  source: toSource(row && row.Source, row && row.PageNo),
  raag: toRaag(row && row.Raag),
  writer: toWriter(row && row.Writer),
});

const toShabadId = (row) => Math.min(...row.Shabads.map((shabad) => shabad.ShabadID));

const toTitle = (gurmukhi) => ({
  gurmukhi,
  unicode: toUnicode(gurmukhi),
  ...toTransliteration(gurmukhi),
});

// An entry of the list of banis or ceremonies.
const toListItem = (row) => {
  const transliterations = toTransliteration(row.Gurmukhi);
  return {
    ID: row.ID,
    token: row.Token,
    gurmukhi: row.Gurmukhi,
    gurmukhiUni: toUnicode(row.Gurmukhi),
    transliteration: transliterations.english,
    transliterations,
    updated: toDate(row.Updated),
  };
};

const lookUp = (query, type, source) => found(banidb.query(query, type, source, MAX_RESULTS));

const firstWithResults = async (searches) => {
  for (let i = 0; i < searches.length; i += 1) {
    // One at a time on purpose: a later search runs only when the earlier found nothing.
    // eslint-disable-next-line no-await-in-loop
    const rows = await searches[i]();
    if (rows.length) {
      return rows;
    }
  }
  return [];
};

// The first letter of each word: how a line typed in English letters is found here.
const toFirstLetters = (text) =>
  text
    .split(/\s+/)
    .map((word) => word[0])
    .join('');

const searchRows = (query, type, source, isGurmukhi) => {
  const ang = () =>
    found(
      banidb.loadAng(
        parseInt(query, 10),
        source === SOURCE_TYPES.ALL_SOURCES ? SOURCE_TYPES.GURU_GRANTH_SAHIB : source,
      ),
    ).then((rows) => rows.sort((a, b) => a.ID - b.ID));
  const by =
    (searchType, text = query) =>
    () =>
      lookUp(text, searchType, source);
  const romanized = by(SEARCH_TYPES.FIRST_LETTERS_ENGLISH, toFirstLetters(query));
  const hasSpaces = /\s/.test(query);

  switch (type) {
    case WEB_SEARCH.ANG:
      return ang();
    case WEB_SEARCH.ROMANIZED:
      return romanized();
    case WEB_SEARCH.AUTO_DETECT:
      if (isGurmukhi) {
        return firstWithResults(
          hasSpaces
            ? [by(SEARCH_TYPES.GURMUKHI_WORD), by(SEARCH_TYPES.FIRST_LETTERS, withoutSpaces(query))]
            : [by(SEARCH_TYPES.FIRST_LETTERS), by(SEARCH_TYPES.FIRST_LETTERS_ANYWHERE)],
        );
      }
      if (/^\d+$/.test(query)) {
        return ang();
      }
      if (!hasSpaces) {
        return firstWithResults([
          by(SEARCH_TYPES.FIRST_LETTERS_ENGLISH),
          by(SEARCH_TYPES.ENGLISH_WORD),
        ]);
      }
      // Four words or more are likelier a line typed in English letters: their
      // first letters rarely match a line by chance.
      return firstWithResults(
        query.split(/\s+/).length >= 4
          ? [romanized, by(SEARCH_TYPES.ENGLISH_WORD)]
          : [by(SEARCH_TYPES.ENGLISH_WORD), romanized],
      );
    case SEARCH_TYPES.FIRST_LETTERS:
    case SEARCH_TYPES.FIRST_LETTERS_ANYWHERE:
    case SEARCH_TYPES.GURMUKHI_WORD:
    case SEARCH_TYPES.ENGLISH_WORD:
    case SEARCH_TYPES.MAIN_LETTERS:
    case SEARCH_TYPES.FIRST_LETTERS_ENGLISH:
      return by(type)();
    default:
      return Promise.resolve([]);
  }
};

const search = async (text, params) => {
  const typed = text.trim();
  const query = typedInUnicode(typed) ? fromUnicode(typed) : typed;
  const page = parseInt(params.get('page'), 10) || 1;
  const rows =
    query && page === 1
      ? await searchRows(
          query,
          parseInt(params.get('searchtype'), 10) || SEARCH_TYPES.FIRST_LETTERS,
          params.get('source') || SOURCE_TYPES.ALL_SOURCES,
          params.get('isGurmukhi') === '1' || typedInUnicode(typed),
        )
      : [];
  const verses = rows.slice(0, MAX_RESULTS).map((row) => ({
    ...toVerse(row),
    shabadId: toShabadId(row),
    ...toOrigin(row),
  }));
  return {
    resultsInfo: {
      totalResults: verses.length,
      pageResults: verses.length,
      pages: { page, resultsPerPage: MAX_RESULTS, totalPages: 1 },
    },
    verses,
  };
};

const shabad = async (shabadId) => {
  const rows = await found(banidb.loadShabad(shabadId));
  if (!rows.length) {
    return null;
  }
  return {
    shabadInfo: { shabadId, pageNo: rows[0].PageNo, ...toOrigin(rows[0]) },
    count: rows.length,
    verses: rows.map((row) => ({ ...toVerse(row), shabadId })),
  };
};

const banis = async () => (await found(banidb.loadBanis())).map(toListItem);

const bani = async (baniId) => {
  // No length given: every line, each marked with the lengths it belongs to.
  const rows = await found(banidb.loadBani(baniId));
  if (!rows.length) {
    return null;
  }
  const firstVerse = rows.map((row) => row.Verse).find(Boolean);
  return {
    baniInfo: { baniID: baniId, ...toTitle(rows[0].Bani.Gurmukhi), ...toOrigin(firstVerse) },
    verses: rows
      .filter((row) => row.Custom || row.Verse)
      .map((row) => ({
        header: row.header,
        mangalPosition: row.MangalPosition,
        existsSGPC: Number(row.existsSGPC),
        existsMedium: Number(row.existsMedium),
        existsTaksal: Number(row.existsTaksal),
        existsBuddhaDal: Number(row.existsBuddhaDal),
        paragraph: row.Paragraph,
        // A bani's line goes by its place in the bani, as in the BaniDB API.
        verse: {
          ...(row.Custom ? toCustomVerse(row.Custom) : toVerse(row.Verse)),
          verseId: row.ID,
        },
      })),
  };
};

// The lists the search filters offer. The page reads each one's id and
// English name.
const writers = async () => ({
  rows: (await found(getFilterOption('writer')))
    .sort((a, b) => a.WriterID - b.WriterID)
    .map((row) => ({
      WriterID: row.WriterID,
      WriterEnglish: row.WriterEnglish,
      WriterGurmukhi: row.WriterGurmukhi,
      WriterUnicode: null,
    })),
});

const raags = async () => ({
  rows: (await found(getFilterOption('raag')))
    // The database has raags with no name yet. They'd show as blank choices.
    .filter((row) => row.RaagEnglish)
    .sort((a, b) => a.RaagID - b.RaagID)
    .map((row) => ({
      RaagID: row.RaagID,
      RaagGurmukhi: row.RaagGurmukhi,
      RaagUnicode: row.RaagUnicode,
      RaagEnglish: row.RaagEnglish,
      RaagWithPage: row.RaagWithPage,
    })),
});

const ceremonies = async () =>
  (await found(banidb.loadCeremonies())).sort((a, b) => a.Seq - b.Seq).map(toListItem);

const ceremony = async (ceremonyId) => {
  const rows = await found(banidb.loadCeremony(ceremonyId));
  if (!rows.length) {
    return null;
  }
  const verses = [];
  rows.forEach((row) => {
    if (row.VerseRange && row.VerseRange.length) {
      row.VerseRange.forEach((verse) => verses.push({ verse: toVerse(verse) }));
    } else if (row.Custom && row.Custom.ID) {
      verses.push({ verse: toCustomVerse(row.Custom) });
    } else if (row.Verse) {
      verses.push({ verse: toVerse(row.Verse) });
    }
  });
  return {
    ceremonyInfo: {
      ceremonyID: ceremonyId,
      ...toTitle(rows[0].Ceremony.Gurmukhi),
      ...toOrigin(null),
    },
    verses,
  };
};

const ROUTES = [
  [/^\/api\/v2\/search\/(.+)$/, search],
  [/^\/api\/v2\/shabads\/(\d+)$/, (id) => shabad(Number(id))],
  [/^\/api\/v2\/banis$/, banis],
  [/^\/api\/v2\/banis\/(\d+)$/, (id) => bani(Number(id))],
  [/^\/api\/v2\/writers$/, writers],
  [/^\/api\/v2\/raags$/, raags],
  [/^\/api\/ceremonies$/, ceremonies],
  [/^\/api\/ceremonies\/(\d+)$/, (id) => ceremony(Number(id))],
];

/**
 * The answer to a request for `pathname` (with `params` after the `?`), as a
 * promise of what to send as JSON: null when there's no such thing.
 */
export const localData = (pathname, params) => {
  for (let i = 0; i < ROUTES.length; i += 1) {
    const [pattern, answer] = ROUTES[i];
    const match = pathname.match(pattern);
    if (match) {
      return match[1] === undefined ? answer() : answer(match[1], params);
    }
  }
  return Promise.resolve(null);
};
