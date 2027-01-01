// Unit tests for guruNames.js — run with: node --test www/main/addons/voice-follow/components/
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const anvaad = require('anvaad-js');

const { slideStrings } = require('../../../common/constants/slidedb');
const {
  isOurText,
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
  moreThanName,
  onlyNameOfVerse,
} = require('./guruNames');

// What is said: the slides' own words.
const said = slideStrings.dhanguruStrings.map((x) => anvaad.unicode(x.gurmukhi));
const hear = (s, text, from, to) => {
  for (let t = from; t <= to; t += 500) noteNames(s, t, text);
};

describe('nameIn', () => {
  it('knows the name of every Dhan Guru slide, and which one', () => {
    assert.equal(said.length, 11);
    said.forEach((text, guru) => {
      assert.deepEqual(nameIn(text), { guru, dhan: true, times: 1, said: 1 }, `slide ${guru + 1}`);
    });
  });
  it('tells Guru Hargobind Sahib and Guru Gobind Singh Ji apart, and takes the last name', () => {
    assert.equal(nameIn(said[5]).guru, 5);
    assert.equal(nameIn(said[9]).guru, 9);
    assert.equal(nameIn(`${said[0]} ${said[9]}`).guru, 9);
  });
  it('knows the name as the model writes it', () => {
    // heard text: a nukta in Guru Tegh Bahadur Ji's name; ਸਿੰਘ after Guru Hargobind Sahib Ji's
    assert.equal(nameIn('ਧੰਨੁ ਗੁਰੂ ਤੇਗ\u0a3c ਬਹਾਦਰ').guru, 8);
    assert.equal(nameIn('ਧੰਨੁ ਗੁਰੂ ਤੇ\u0a5a ਬਹਾਦਰ').guru, 8);
    assert.equal(nameIn('ਧਨ ਗੁਰੂ ਹਰਿਗੋਬਿੰਦ ਸਿੰਘ ਸਾਹਿਬ ਜੀ').guru, 5);
    assert.equal(nameIn('ਗੁਰੂ ਤੇਗ\u0a3c ਬਹਾਦਰ').guru, 8);
    assert.equal(nameIn('ਨ ਗੁਰੂ ਹਰਿਗੋਬਿੰਦ ਸਿੰਘ ਸਾਹਿਬ ਜੀ').guru, 5);
  });
  it('knows the names of Guru Hargobind Sahib Ji and Guru Har Rai Ji with a letter less', () => {
    ['ਸ੍ਰੀ ਗੁਰੂ ਹਰੂ ਗੋਬਿੰਦ ਸਾਹਿਬ', 'ਗੁਰੂ ਹੂ ਗੋਬਿੰਦ ਸਾਹਿਬ', 'ਗੁਰੂ ਰੂ ਗੋਬਿੰਦ ਸਿੰਘ ਸਾਹਿਬ'].forEach(
      (heard) => assert.equal(nameIn(heard).guru, 5),
    );
    assert.equal(nameIn('ਗੁਰੂ ਗੋਬਿੰਦ ਸਿੰਘ ਸਾਹਿਬ').guru, 9);
    ['ਧਨੁ ਧੰਨੁ ਸ੍ਰੀ ਗੁਰੂ ਹਰਾਇ', 'ਧੰਨੁ ਸ੍ਰੀ ਗੁਰੂ ਹਰਾ ਸਿਬ ਜੀ', 'ਧੰਨੁ ਗੁਰੂ ਹਰਿ ਰਾਇ ਸਾਹਿਬ'].forEach(
      (heard) => assert.equal(nameIn(heard).guru, 6),
    );
    assert.equal(nameIn('ਧੰਨੁ ਗੁਰੂ ਹਰਿ'), null);
  });
  it('needs more than a name alone, Waheguru or nothing', () => {
    ['', null, 'ਨਾਨਕ', 'ਧੰਨ ਧੰਨ', anvaad.unicode(slideStrings.waheguru)].forEach((text) =>
      assert.equal(nameIn(text), null),
    );
  });
});

describe('besideName', () => {
  it('leaves nothing of a name said alone', () => {
    said.forEach((text) => assert.equal(besideName(text).trim(), ''));
  });
  it('keeps what else was heard', () => {
    assert.match(besideName(`${said[0]} ਸੰਗਤ`), /ਸੰਗਤ/);
  });
});

describe('guruNow', () => {
  it('needs two looks a second apart', () => {
    const s = createGuruNames();
    hear(s, said[0], 1000, 1500);
    assert.equal(guruNow(s, 1500), null);
    hear(s, said[0], 2000, 2000);
    assert.equal(guruNow(s, 2000), 0);
  });
  it('someone speaking: only a name said again and again', () => {
    const s = createGuruNames();
    hear(s, said[0], 1000, 5000);
    assert.equal(guruNow(s, 5000, true), null);
    hear(s, said[0], 5500, 7000);
    assert.equal(guruNow(s, 7000, true), 0);
  });
  it('someone speaking: the names said with Dhan again, or one after another', () => {
    const again = createGuruNames();
    hear(again, `${said[0]} ${said[0]}`, 1000, 2000);
    assert.equal(guruNow(again, 2000, true), 0);
    const lost = createGuruNames(); // Dhan was said, and not heard
    hear(lost, 'ਗੁਰੂ ਤੇਗ\u0a3c ਬਹਾਦਰ '.repeat(3), 1000, 2000);
    assert.equal(guruNow(lost, 2000, true), 8);
    const list = createGuruNames();
    hear(list, said[0], 1000, 3000);
    assert.equal(guruNow(list, 3000, true), null);
    hear(list, `${said[0]} ${said[1]}`, 3500, 4500);
    assert.equal(guruNow(list, 4500, true), 1);
  });
  it('without Dhan: only sung over and over', () => {
    const name = said[9].split(' ').slice(1).join(' ');
    assert.deepEqual(nameIn(name), {
      guru: 9,
      dhan: false,
      times: 1,
      said: 0,
    });
    const once = createGuruNames();
    hear(once, name, 1000, 9500);
    assert.equal(guruNow(once, 9500), null);
    hear(once, name, 10000, 10000);
    assert.equal(guruNow(once, 10000), 9, 'longer than one mention');
    const dhun = createGuruNames();
    hear(dhun, `${name} ${name}`, 1000, 5000);
    assert.equal(guruNow(dhun, 5000), null);
    hear(dhun, `${name} ${name}`, 5500, 7000);
    assert.equal(guruNow(dhun, 7000), 9);
    assert.equal(guruNow(dhun, 7000, true), null, 'spoken');
  });
  it('follows the name said now', () => {
    const s = createGuruNames();
    hear(s, said[0], 1000, 5000);
    hear(s, said[9], 5500, 7000);
    assert.equal(guruNow(s, 7000), 9);
  });
  it('is not now any more once no name is heard', () => {
    const s = createGuruNames();
    hear(s, said[0], 1000, 5000);
    assert.equal(guruNow(s, 8900), 0);
    assert.equal(guruNow(s, 9100), null);
    assert.equal(wahegurusTurn(s, 7900), false);
    assert.equal(wahegurusTurn(s, 8000), true);
    assert.equal(namesOver(s, 14900), false);
    assert.equal(namesOver(s, 15000), true);
  });
});

describe('guruListed', () => {
  it('lists a name heard with Dhan at once, before its slide', () => {
    const s = createGuruNames();
    hear(s, said[0], 1000, 1000);
    assert.equal(guruNow(s, 1000), null);
    assert.equal(guruListed(s, 1000), 0);
    assert.equal(guruListed(s, 9000), 0);
    assert.equal(guruListed(s, 9100), null);
  });
  it('without Dhan: from the second time it is heard', () => {
    const s = createGuruNames();
    const name = said[9].split(' ').slice(1).join(' ');
    hear(s, name, 1000, 1000);
    assert.equal(guruListed(s, 1000), null);
    hear(s, name, 1500, 1500);
    assert.equal(guruListed(s, 1500), 9);
  });
  it('nothing before a name; a name the sevadaar put up stays as one just heard', () => {
    const s = createGuruNames();
    assert.equal(guruListed(s, 1000), null);
    hear(s, said[0], 1000, 1000);
    namePicked(s, 8000);
    assert.equal(namesOver(s, 17900), false);
    assert.equal(namesOver(s, 18000), true);
  });
});

describe('isOurText', () => {
  const ours = (text, guru, isAnnouncement = false) =>
    isOurText(slideStrings, { text, guru, isAnnouncement });
  const name = (guru) => slideStrings.dhanguruStrings[guru].gurmukhi;
  it('Waheguru, or the name Autopilot put up', () => {
    assert.equal(ours(slideStrings.waheguru, null), true);
    assert.equal(ours(name(0), 0), true);
  });
  it("the sevadaar's: an announcement, another name, a name while ours is Waheguru, other text", () => {
    assert.equal(ours(name(0), 0, true), false);
    assert.equal(ours(name(9), 0), false);
    assert.equal(ours(name(0), null), false);
    assert.equal(ours(slideStrings.waheguru, 0), false, 'Waheguru put up over the name');
    assert.equal(ours('', null), false);
  });
});

describe('hasGuruName', () => {
  it('by verse ID', () => {
    assert.equal(hasGuruName([1, 6996]), true);
    assert.equal(hasGuruName([402257]), true);
    assert.equal(hasGuruName([402152, 402258]), false);
    assert.equal(hasGuruName([1, 2, undefined]), false);
    assert.equal(hasGuruName(null), false);
  });
  it("only the same Guru Sahib's name may be the pangti's own", () => {
    const s = createGuruNames();
    assert.equal(nameOfVerse(s, 6996), true);
    hear(s, said[8], 1000, 2000);
    assert.equal(nameOfVerse(s, 402166), false);
    hear(s, said[9], 2500, 3000);
    assert.equal(nameOfVerse(s, 402166), true);
    assert.equal(nameOfVerse(s, 1), false);
  });
  it('Guru Hargobind Sahib Ji stays while his name is heard without ਹਰਿ', () => {
    const s = createGuruNames();
    hear(s, 'ਧੰਨੁ ਸ੍ਰੀ ਗੁਰੂ ਹਰਿਗੋਬਿੰਦ ਸਾਹਿਬ', 1000, 2000);
    hear(s, 'ਧੰਨੁ ਸ੍ਰੀ ਗੁਰੂ ਗੋਬਿੰਦ ਸਿੰਘ ਸਾਹਿਬ', 2500, 12000);
    assert.equal(guruNow(s, 12000), 5);
    hear(s, 'ਧੰਨੁ ਸ੍ਰੀ ਗੁਰੂ ਗੋਬਿੰਦ ਸਿੰਘ ਸਾਹਿਬ', 14500, 17000);
    assert.equal(guruNow(s, 17000), 9); // it is the other name after all
  });
  it('only the name heard does not open a Shabad that has it', () => {
    const s = createGuruNames();
    const name = 'ਗੁਰ ਗੋਬਿੰਦ ਸਿੰਘ ਸਾਹਿਬਿ';
    hear(s, name, 1000, 2000);
    assert.equal(moreThanName(`${name} ਗੁਰ ਗੋਬਿਗੋਬਿੰਦ ਸਿਹਿਬਿ ਸਿੰ`, 9), false);
    assert.equal(onlyNameOfVerse(s, 2000, 402166, `${name} ${name}`), true);
    assert.equal(onlyNameOfVerse(s, 2000, 402166, `${name} ਖਖਖਖ ਟਟਟਟ`), false); // more is heard
    assert.equal(onlyNameOfVerse(s, 2000, 6996, name), false); // another Guru Sahib's
    assert.equal(onlyNameOfVerse(s, 20000, 402166, name), false); // long ago
  });
});
