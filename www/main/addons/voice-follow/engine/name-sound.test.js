// The names of Guru Sahibaan by their sound: made-up letter scores, no speech model needed.
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const { NameSound, NAMES } = require('./name-sound');

const VOCAB = [
  '<blk>',
  '▁',
  ...new Set([...`ਗੁਰੂਧੰਨੁਸ੍ਰੀਵਾਹਿਜ${NAMES.flat().join('')}`.normalize('NFD').replace(/ /g, '')]),
];
const model = { vocab: VOCAB, blank: 0 };
// Scores in which this text is heard, three frames a letter; `wrong` (place: letter) is heard in place of
// a letter, which then is the second best.
function heard(text, wrong = {}) {
  const letters = [...text.normalize('NFD')].map((ch) => VOCAB.indexOf(ch === ' ' ? '▁' : ch));
  const C = VOCAB.length;
  const frames = 3 * letters.length;
  const data = new Float32Array(frames * C).fill(-12);
  letters.forEach((id, i) => {
    data[3 * i * C] = 0;
    data[(3 * i + 2) * C] = 0;
    data[(3 * i + 1) * C + id] = 0;
    if (wrong[i]) {
      data[(3 * i + 1) * C + id] = -2;
      data[(3 * i + 1) * C + VOCAB.indexOf(wrong[i])] = 0;
    }
  });
  return { data, frames, C };
}
const names = NameSound.of(model);

describe('name-sound', () => {
  it('each name, with Dhan and without', () => {
    NAMES.forEach((spelt, guru) =>
      spelt.forEach((name) => {
        const [x, ...more] = names.find(heard(`ਧੰਨ ਗੁਰੂ ${name}`));
        assert.deepEqual([x.guru, x.dhan, more.length], [guru, true, 0]);
        assert.ok(x.fit > 0.95);
        assert.equal(names.find(heard(`ਵਾਹ ਗੁਰੂ ${name}`))[0].dhan, false);
      }),
    );
  });
  it('in order, each where it is said', () => {
    const found = names.find(heard('ਧੰਨ ਗੁਰੂ ਨਾਨਕ ਧੰਨ ਗੁਰੂ ਅੰਗਦ ਗੁਰੂ ਨਾਨਕ'));
    assert.deepEqual(
      found.map((x) => x.guru),
      [0, 1, 0],
    );
    assert.ok(found[0].to < found[1].from && found[1].to < found[2].from);
  });
  it('a letter heard as another one: still the name, a little less sure', () => {
    const [x] = names.find(heard('ਗੁਰੂ ਤੇਗ ਬਹਾਦਰ', { 5: 'ਦ' }));
    assert.equal(x.guru, 8);
    assert.ok(x.fit < 0.95 && x.fit > 0.7);
  });
  it('ਗੁਰੂ or a name alone is none', () => {
    ['ਵਾਹਿਗੁਰੂ ਵਾਹਿਗੁਰੂ', 'ਨਾਨਕ', 'ਗੋਬਿੰਦ', 'ਗੁਰੂ ਜੀ'].forEach((text) =>
      assert.ok(
        names.find(heard(text)).every((x) => x.fit < 0.6),
        text,
      ),
    );
  });
  it('a model that does not write letter by letter: none', () => {
    assert.equal(NameSound.of({ vocab: ['<blk>', '▁ਗੁਰੂ'], blank: 0 }), null);
  });
});
