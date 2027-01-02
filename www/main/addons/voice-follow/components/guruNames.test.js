// Unit tests for guruNames.js — run with: node --test www/main/addons/voice-follow/components/
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const anvaad = require('anvaad-js');

const { slideStrings } = require('../../../common/constants/slidedb');
const {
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
  nameKept,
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

describe('ourSlideSays', () => {
  it("a Guru Sahib's name while its slide is up, otherwise Waheguru", () => {
    slideStrings.dhanguruStrings.forEach(({ gurmukhi }) =>
      assert.equal(ourSlideSays(slideStrings, gurmukhi), gurmukhi),
    );
    ['', undefined, slideStrings.waheguru].forEach((text) =>
      assert.equal(ourSlideSays(slideStrings, text), slideStrings.waheguru),
    );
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
    assert.equal(hasGuruName([402145, 402258]), false);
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
  it('a name heard now, and whose pangti it may be', () => {
    const s = createGuruNames();
    hear(s, said[9], 1000, 2000);
    assert.equal(isNameOfVerse(s, 2000, 402166), true);
    assert.equal(isNameOfVerse(s, 2000, 6996), false); // another Guru Sahib's
    assert.equal(isNameOfVerse(s, 20000, 402166), false); // long ago
    assert.equal(hasGuruName([402166], 9), true);
    assert.equal(hasGuruName([402166], 0), false);
  });
});

describe('guruNames: by sound', () => {
  // Names said at these times (ms): [guru, from, to, { dhan, fit }], as each window of 10 s tells them.
  const listen = (s, all, from, to, speaking = false) => {
    const up = [];
    for (let now = from; now <= to; now += 500) {
      const names = all
        .filter(([, a, b]) => b <= now && a >= now - 10000)
        .map(([guru, a, b, { dhan = false, fit = 1, like = null, by = 0 } = {}]) => ({
          dhan,
          fits: said.map((_, i) => (i === guru ? fit : (i === like && fit - by) || 0)),
          from: (now - a) / 1000,
          to: (now - b) / 1000,
        }));
      noteSaid(s, now, names, 10);
      up.push(guruNow(s, now, speaking));
    }
    return up;
  };
  const DHAN = { dhan: true };
  it('one after another, spoken: each has its slide within a second, and none comes back', () => {
    const all = [0, 0, 1, 1, 2, 2].map((g, i) => [g, 2000 * i, 2000 * i + 1200, DHAN]);
    const up = listen(createGuruNames(), all, 1000, 14000, true);
    const seen = up.filter((g, i) => g != null && g !== up[i - 1]);
    assert.deepEqual(seen, [0, 1, 2]);
    assert.equal(up[Math.round((5200 + 500 - 1000) / 500) + 1], 1); // said the first time until 5.2 s
  });
  it('said in passing (katha): no slide, sung it has one', () => {
    const all = [
      [0, 1000, 2200, DHAN],
      [0, 9000, 10200, DHAN],
    ];
    assert.ok(listen(createGuruNames(), all, 1000, 16000, true).every((g) => g == null));
    assert.ok(listen(createGuruNames(), all, 1000, 16000).includes(0));
  });
  it('without Dhan: twice in a row, not once', () => {
    const row = [
      [8, 1000, 2200],
      [8, 2800, 4000],
    ];
    assert.ok(listen(createGuruNames(), row, 1000, 6000, true).includes(8));
    assert.ok(listen(createGuruNames(), row.slice(0, 1), 1000, 9000).every((g) => g == null));
  });
  it('spoken with no Dhan: two names one after another are a sakhi, three are a list', () => {
    const row = [0, 1, 2].map((g) => [g, 1000 + 2000 * g, 2200 + 2000 * g]);
    assert.ok(
      listen(createGuruNames(), row.slice(0, 2), 1000, 12000, true).every((g) => g == null),
    );
    assert.ok(listen(createGuruNames(), row, 1000, 12000, true).includes(2));
  });
  it('a slide stays while someone says the name as a jaap, not for a name in passing', () => {
    const kept = (names) => {
      const s = createGuruNames();
      listen(s, names, 1000, 27000, true);
      return nameKept(s, 27000, 0);
    };
    const every = (n, how) =>
      [0, 1, 2, 3].slice(-n).map((i) => [0, 6000 * i + 6000, 6000 * i + 7000, how]);
    assert.equal(kept(every(3, DHAN)), true);
    assert.equal(kept(every(2, DHAN)), false);
    assert.equal(kept(every(3)), false);
    assert.equal(kept(every(4)), true);
    assert.equal(kept([[10, 6000, 7000], ...every(3)]), false);
  });
  it('a slow jaap with no Dhan: the third time, and not when spoken or far apart', () => {
    const every = (ms) => [0, 1, 2].map((i) => [8, 1000 + i * ms, 3000 + i * ms]);
    assert.ok(listen(createGuruNames(), every(7000), 1000, 17000).every((g) => g == null));
    assert.ok(listen(createGuruNames(), every(7000), 1000, 20000).includes(8));
    assert.ok(listen(createGuruNames(), every(7000), 1000, 20000, true).every((g) => g == null));
    assert.ok(listen(createGuruNames(), every(12000), 1000, 34000).every((g) => g == null));
  });
  it('heard too little, or in one window only: not a name', () => {
    const poor = [
      [6, 1000, 2000, { dhan: true, fit: 0.5 }],
      [6, 2600, 3600, { dhan: true, fit: 0.5 }],
    ];
    assert.ok(listen(createGuruNames(), poor, 1000, 6000).every((g) => g == null));
    const s = createGuruNames();
    noteSaid(s, 3000, [{ dhan: true, fits: said.map((_, i) => +(i === 6)), from: 1, to: 0 }], 10);
    assert.equal(guruNow(s, 3000), null);
  });
  it('two names that sound alike: no change on a near tie, one on a sure name or the second time', () => {
    const near = { dhan: true, fit: 0.9, like: 2, by: 0.2 };
    const sure = { dhan: true, fit: 0.9, like: 2, by: 0.5 };
    const names = (third) => [
      [2, 0, 1200, DHAN],
      [2, 2000, 3200, DHAN],
      [3, 4000, 5200, third],
    ];
    const changes = (all) => {
      const up = listen(createGuruNames(), all, 1000, 12000).filter((g) => g != null);
      return up.filter((g, i) => g !== up[i - 1]);
    };
    assert.deepEqual(changes(names(near)), [2]);
    assert.deepEqual(changes([...names(near), [2, 6000, 7200, DHAN]]), [2]);
    assert.deepEqual(changes([...names(near), [3, 6000, 7200, near]]), [2, 3]);
    assert.deepEqual(changes(names(sure)), [2, 3]);
  });
  it('listed once said with Dhan; over some time after', () => {
    const s = createGuruNames();
    listen(s, [[3, 1000, 2000, DHAN]], 1000, 2500, true);
    assert.equal(guruListed(s, 2500), 3);
    assert.equal(guruListed(s, 12000), null);
    assert.equal(namesOver(s, 5000), false);
    assert.equal(namesOver(s, 13000), true);
  });
});
