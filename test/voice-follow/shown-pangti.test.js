// The Autopilot panel shows every pangti exactly as the database has it, and the pangtis kept for the unit
// tests are the database's own. Needs VF_BANIDB_USER_DATA (a folder with the database; opened read-only).
const test = require('node:test');
const assert = require('node:assert/strict');
const fixture = require('./fixtures/same-gurbani.json');
const {
  readPangti,
  shownText,
  shownWords,
} = require('../../www/main/addons/voice-follow/components/shownPangti');

const userData = process.env.VF_BANIDB_USER_DATA;

test('every pangti in the database is shown as written', { skip: !userData }, async () => {
  // eslint-disable-next-line global-require
  const corpus = await require('./canonical-corpus').readCorpus(userData);
  const differs = (shown) => corpus.filter((r) => !shown(r)).map((r) => r.verseId);
  assert.ok(corpus.length > 100000);
  assert.deepEqual(
    differs((r) => shownText(readPangti(r.ascii)) === r.ascii),
    [],
  );
  // The marked cards pair each word with its reading, so both must have the same words.
  assert.deepEqual(
    differs(
      (r) => shownWords(readPangti(r.ascii)).length === r.text.split(/\s+/).filter(Boolean).length,
    ),
    [],
  );
  const byId = new Map(corpus.map((r) => [r.verseId, r]));
  [...fixture.sameGurbani, ...fixture.shareOnePangti].forEach(({ shabadId, pangtis }) =>
    pangtis.forEach((p) => {
      assert.equal(p.ascii, byId.get(p.verseId).ascii, `verse ${p.verseId}`);
      assert.ok(byId.get(p.verseId).shabadIds.includes(shabadId));
    }),
  );
});
