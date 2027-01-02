// Every pangti that the name matcher takes for a Guru Sahib's name is in guruNameVerses.js: a name slide would
// otherwise come up while that pangti is sung. Reads the Gurbani database, and looks at verse IDs only.
//   VF_BANIDB_USER_DATA=<folder with the Gurbani database> node test/voice-follow/guru-name-verses.test.js
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { readCorpus } = require('./canonical-corpus');
const { NameSound, NAMES } = require('../../www/main/addons/voice-follow/engine/name-sound');
const {
  nameIn,
  sharesNameWords,
  SOUND_FIT,
} = require('../../www/main/addons/voice-follow/components/guruNames');
const { NAME_VERSES } = require('../../www/main/addons/voice-follow/components/guruNameVerses');

const userData = process.env.VF_BANIDB_USER_DATA;

test(
  'every pangti heard as a name is listed under that name',
  { skip: !userData && 'needs the Gurbani database' },
  async () => {
    // The pangtis with ਗੁਰ and a name as the database spells them: 355 of the 366 listed. All of the
    // database takes minutes; it was gone through once, for the list.
    const verses = (await readCorpus(userData)).filter((v) => sharesNameWords(v.text));
    const signs = (text) => [...text.normalize('NFD')];
    const letters = new Set(signs([...verses.map((v) => v.text), ...NAMES.flat()].join('')));
    const vocab = [
      '<blk>',
      '▁',
      ...[...letters].filter((ch) => /[\u0a00-\u0a63\u0a70-\u0a75]/.test(ch)),
    ];
    signs('ਗੁਰੂਧੰਨੁ').forEach((ch) => vocab.includes(ch) || vocab.push(ch));
    const at = new Map(vocab.map((ch, i) => [ch, i]));
    const names = NameSound.of({ vocab, blank: 0 });
    const C = vocab.length;
    const missing = [];
    verses.forEach(({ verseId, text }) => {
      // Each letter of the pangti heard perfectly: a blank, the letter, a blank.
      const ids = signs(text)
        .map((ch) => (ch === ' ' ? 1 : at.get(ch)))
        .filter((id) => id != null);
      const frames = 3 * ids.length;
      const data = new Float32Array(frames * C).fill(-12);
      ids.forEach((id, i) => {
        data[3 * i * C] = 0;
        data[(3 * i + 1) * C + id] = 0;
        data[(3 * i + 2) * C] = 0;
      });
      const heard = names
        .find({ data, frames, C })
        .filter((x) => x.fit >= SOUND_FIT)
        .map((x) => x.guru);
      const read = nameIn(text);
      if (read) heard.push(read.guru);
      heard.forEach((guru) => {
        if (!(NAME_VERSES.get(verseId) || []).includes(guru)) missing.push([verseId, guru]);
      });
    });
    assert.deepEqual(missing, []);
  },
);
