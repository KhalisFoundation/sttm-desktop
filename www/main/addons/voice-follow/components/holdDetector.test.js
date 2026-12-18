const test = require('node:test');
const assert = require('node:assert');
const { createHoldDetector } = require('./holdDetector');

const SPEECH = { speech: 0.8, singing: 0.02, music: 0.05 };
const SINGING = { speech: 0.1, singing: 0.5, music: 0.6 };

function rig() {
  let t = 1000000;
  const holds = [];
  const searches = [];
  const d = createHoldDetector({
    now: () => t,
    linesOf: () => Promise.resolve(['ਸੁਣਿ ਸੁਣਿ ਜੀਵਾ ਸੋਇ ਤਿਨਾ ਕੀ', 'ਜਿਨੑ ਅਪੁਨਾ ਪ੍ਰਭੁ ਜਾਤਾ']),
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

test('katha: 30 s of speech that fits nothing holds the slide; a Shabad put up ends it', () => {
  const { d, holds, windows, advance } = rig();
  d.start();
  d.screen({ shabadId: 1, verseId: 10 }, true);
  advance(25000); // past the just-put-up grace
  windows(SPEECH, 16);
  for (let i = 0; i < 20 && !holds.length; i += 1) windows(SPEECH, 1);
  assert.deepStrictEqual(holds, ['talk']);
  // a new Shabad found: shown, the hold ends (on probation)
  assert.strictEqual(d.offer({ shabadId: 2, verseId: 20 }), true);
  assert.deepStrictEqual(holds, ['talk', null]);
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
