const test = require('node:test');
const assert = require('node:assert');
const { createHoldDetector } = require('./holdDetector');

const SPEECH = { speech: 0.8, singing: 0.02, music: 0.05 };
const SINGING = { speech: 0.1, singing: 0.5, music: 0.6 };

const LINES = [
  'ਸੁਣਿ ਸੁਣਿ ਜੀਵਾ ਸੋਇ ਤਿਨਾ ਕੀ',
  'ਜਿਨੑ ਅਪੁਨਾ ਪ੍ਰਭੁ ਜਾਤਾ',
  'ਹਰਿ ਨਾਮੁ ਅਰਾਧਹਿ ਨਾਮੁ ਵਖਾਣਹਿ',
];

function rig() {
  let t = 1000000;
  const holds = [];
  const searches = [];
  const d = createHoldDetector({
    now: () => t,
    linesOf: () => Promise.resolve(LINES),
    searchIndex: () => Promise.resolve(0.1),
    onHold: (kind) => holds.push(kind),
    onSearch: (why) => searches.push(why),
  });
  const advance = (ms) => {
    t += ms;
  };
  // n classifier windows, 2 s apart
  const windows = (r, n) => {
    for (let i = 0; i < n; i += 1) {
      advance(2000);
      d.sound(r);
    }
  };
  return { d, holds, searches, advance, windows };
}

test('an Ardas pangti said (not sung) holds; singing ends it and the models search afresh', () => {
  const { d, holds, searches, windows } = rig();
  d.start();
  d.screen({ shabadId: 1, verseId: 10 }, true);
  windows(SPEECH, 2);
  assert.strictEqual(d.offer({ shabadId: 906, verseId: 11825 }), false); // kept off the screen
  assert.deepStrictEqual(holds, ['ardas']);
  // another Shabad found in the Ardas's own words, within its pauri: still held
  assert.strictEqual(d.offer({ shabadId: 5, verseId: 50 }), false);
  windows(SPEECH, 10); // 20 s: the pauri is over, a fresh search
  assert.deepStrictEqual(searches, ['hold']);
  windows(SINGING, 4); // about 8 s of singing
  assert.deepStrictEqual(holds, ['ardas', null]);
  assert.deepStrictEqual(searches, ['hold', 'singing']);
});

test('an Ardas pangti sung as kirtan is not Ardas', () => {
  const { d, holds, windows } = rig();
  d.start();
  windows(SINGING, 3);
  assert.strictEqual(d.offer({ shabadId: 906, verseId: 11825 }), true);
  assert.deepStrictEqual(holds, []);
});

test('the sevadaar changing the screen ends a hold', () => {
  const { d, holds, windows } = rig();
  d.start();
  windows(SPEECH, 2);
  d.offer({ shabadId: 906, verseId: 11825 });
  d.screen({ shabadId: 77, verseId: 700 }, false);
  assert.deepStrictEqual(holds, ['ardas', null]);
});

test('katha: 30 s of speech that fits nothing holds the slide; one Shabad found keeps it', () => {
  const { d, holds, windows, advance } = rig();
  d.start();
  d.screen({ shabadId: 1, verseId: 10 }, true);
  advance(25000); // past the just-put-up grace
  windows(SPEECH, 16);
  for (let i = 0; i < 20 && !holds.length; i += 1) windows(SPEECH, 1);
  assert.deepStrictEqual(holds, ['talk']);
  // a new Shabad found: one find alone never ends the hold
  assert.strictEqual(d.offer({ shabadId: 2, verseId: 20 }), false);
  assert.deepStrictEqual(holds, ['talk']);
});

test('no hold outlasts the cap', () => {
  const { d, holds, windows, advance } = rig();
  d.start();
  windows(SPEECH, 2);
  d.offer({ shabadId: 906, verseId: 11825 });
  advance(10 * 60 * 1000);
  d.tick();
  assert.deepStrictEqual(holds, ['ardas', null]);
});

// Speech until a hold goes up, or max classifier windows; returns the seconds it took, or null.
const secondsToHold = ({ holds, windows }, max) => {
  for (let i = 1; i <= max; i += 1) {
    windows(SPEECH, 1);
    if (holds.length) return i * 2;
  }
  return null;
};
// Pangtis put up in order, 4 s apart, as any model would: ending on Shabad 100, verse 1000.
const read = (r, sound, { cross = false } = {}) => {
  r.d.start();
  for (let i = 0; i <= 5; i += 1) {
    r.windows(sound, 2);
    r.d.screen({ shabadId: cross && i < 3 ? 99 : 100, verseId: 995 + i }, true);
  }
};

test('Akhand Paath: 110 s on one line is still the reading; katha only once it stopped 2 min', () => {
  const r = rig();
  read(r, SPEECH, { cross: true });
  assert.strictEqual(secondsToHold(r, 55), null);
  const more = secondsToHold(r, 30);
  assert.ok(more != null && 110 + more >= 120);
  assert.deepStrictEqual(r.holds, ['talk']);
});

test('the Ardas pauri reached by a Sukhmani Sahib paath is that paath; after another paath it is Ardas', () => {
  const sukhmani = rig();
  sukhmani.d.start();
  for (let i = 0; i <= 5; i += 1) {
    sukhmani.windows(SPEECH, 2);
    sukhmani.d.screen({ shabadId: 905, verseId: 11819 + i }, true);
  }
  assert.strictEqual(sukhmani.d.offer({ shabadId: 906, verseId: 11825 }), true);
  sukhmani.d.screen({ shabadId: 906, verseId: 11825 }, true);
  sukhmani.windows(SPEECH, 3);
  assert.deepStrictEqual(sukhmani.holds, []);

  const other = rig();
  read(other, SPEECH, { cross: true });
  assert.strictEqual(other.d.offer({ shabadId: 906, verseId: 11825 }), false);
  assert.deepStrictEqual(other.holds, ['ardas']);
});

test('an Ardas pangti left under the slide does not bring the hold back once singing ended it', () => {
  const { d, holds, windows } = rig();
  d.start();
  d.screen({ shabadId: 906, verseId: 11826 }, true);
  windows(SPEECH, 2);
  assert.deepStrictEqual(holds, ['ardas']);
  d.screen({ slide: true }, true);
  windows(SPEECH, 12);
  windows(SINGING, 4);
  windows(SPEECH, 3);
  assert.deepStrictEqual(holds, ['ardas', null]);
});

test('a reading within one Shabad keeps the 45 s rule', () => {
  const r = rig();
  read(r, SPEECH);
  const s = secondsToHold(r, 55);
  assert.ok(s >= 45 && s < 110);
});

test('kirtan sung in the same order is not a reading: katha after it holds sooner', () => {
  const r = rig();
  read(r, SINGING, { cross: true });
  const s = secondsToHold(r, 55);
  assert.ok(s != null && s < 60);
});

test('a Shabad elsewhere, or the sevadaar, ends the reading', () => {
  [true, false].forEach((byModel) => {
    const r = rig();
    read(r, SPEECH, { cross: true });
    r.d.screen({ shabadId: 3000, verseId: 38000 }, byModel);
    r.d.screen({ shabadId: 3000, verseId: 38001 }, true);
    const s = secondsToHold(r, 55);
    assert.ok(s != null && s < 110);
  });
});

test('Akhand Paath: words that go on fitting the Shabad on screen are reading', async () => {
  const r = rig();
  read(r, SPEECH, { cross: true });
  await new Promise(setImmediate); // the Shabad's lines are loaded
  for (let i = 0; i < 10; i += 1) {
    r.windows(SPEECH, 15);
    r.d.heard('ਸੁਣਿ ਸੁਣਿ ਜੀਵਾ ਸੋਇ ਤਿਨਾ ਕੀ');
    r.d.heard('ਸੁਣਿ ਸੁਣਿ ਜੀਵਾ ਸੋਇ ਤਿਨਾ ਕੀ');
  }
  assert.deepStrictEqual(r.holds, []); // 5 min on one pangti
});

// The Shabad offered during a hold is heard, pangti after pangti, and goes up.
const prove = async (r, shabadId) => {
  await new Promise(setImmediate); // its lines are loaded
  LINES.forEach((line) => {
    r.advance(4000);
    r.d.heard(line);
  });
  assert.strictEqual(r.d.offer({ shabadId, verseId: 1012 }), true);
};

test('a Shabad found during a hold goes up once its pangtis are heard, not one quoted', async () => {
  const r = rig();
  r.d.start();
  secondsToHold(r, 40);
  assert.strictEqual(r.d.offer({ shabadId: 7, verseId: 70 }), false);
  await new Promise(setImmediate);
  for (let i = 0; i < 6; i += 1) {
    r.advance(2000);
    r.d.heard(LINES[0]); // one pangti quoted again and again
  }
  assert.strictEqual(r.d.offer({ shabadId: 7, verseId: 71 }), false);
  await prove(r, 7);
  assert.deepStrictEqual(r.holds, ['talk', null]);
});

test('a long katha outlasts the 10 minute failsafe while the speech goes on', () => {
  const r = rig();
  r.d.start();
  secondsToHold(r, 40);
  r.windows(SPEECH, 600); // 20 min
  assert.deepStrictEqual(r.holds, ['talk']);
});

// After a katha hold out of Akhand Paath, `shabadId` is found and speech goes on.
const heldAgainAfter = async (shabadId) => {
  const r = rig();
  read(r, SPEECH, { cross: true });
  secondsToHold(r, 90);
  if (!r.d.offer({ shabadId, verseId: 1010 })) await prove(r, shabadId);
  r.d.screen({ shabadId, verseId: 1010 }, true);
  r.holds.length = 0;
  r.windows(SPEECH, 10); // 20 s without a line moving on: the probation is up
  return r.holds.slice();
};

test('after that hold, a Shabad just ahead is the paath going on; one far off is on probation', async () => {
  assert.deepStrictEqual(await heldAgainAfter(101), []);
  assert.deepStrictEqual(await heldAgainAfter(3000), ['talk']);
});
