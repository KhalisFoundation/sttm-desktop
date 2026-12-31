const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fixture = require('../../../../../test/voice-follow/fixtures/same-gurbani.json');
const { readPangti, shownText, shownWords } = require('./shownPangti');

const pangtis = [...fixture.sameGurbani, ...fixture.shareOnePangti].flatMap((s) => s.pangtis);

describe('shownPangti', () => {
  it('shows a pangti as the database wrote it, whole and word by word', () => {
    pangtis.forEach(({ ascii }) => {
      const uni = readPangti(ascii);
      assert.equal(shownText(uni), ascii);
      assert.equal(shownWords(uni).join(' '), ascii.trim());
    });
  });
  it('keeps the database text when the Unicode reading is read again', () => {
    const { ascii } = pangtis[0];
    readPangti(readPangti(ascii));
    assert.equal(shownText(readPangti(ascii)), ascii);
  });
  it('gives nothing for nothing', () => {
    assert.equal(readPangti(undefined), '');
    assert.equal(shownText(null), '');
    assert.deepEqual(shownWords(''), []);
  });
});
