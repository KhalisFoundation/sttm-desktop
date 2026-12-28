const test = require('node:test');
const assert = require('node:assert');
const { score } = require('./score');
const { compare } = require('./check');

const key = {
  shabads: [
    { ids: [10], start: 0, end: 50 },
    { ids: [20, 'bani:3'], start: 50, end: 100 },
  ],
};
const shabad = (t, shabadId, verseId) => ({ t, type: 'shabad', shabadId, verseId });

test('time before the Shabad comes up is blank, the old Shabad after a change is wrong', () => {
  const events = [shabad(10, 10, 1), shabad(65, 20, 2)];
  assert.deepStrictEqual(score({ seconds: 100, events }, key), {
    rightShabadPct: 75,
    wrongShabadS: 15,
    blankS: 10,
    slowestFindS: 15,
  });
});

test('a Bani the key names counts as right; the Waheguru slide counts as blank', () => {
  const events = [
    shabad(0, 10, 1),
    shabad(50, 'bani:3'),
    { t: 90, type: 'seeking', visible: true },
  ];
  const m = score({ seconds: 100, events }, key);
  assert.strictEqual(m.rightShabadPct, 90);
  assert.strictEqual(m.blankS, 10);
});

test('a Shabad that never comes up counts its whole length as the time to find it', () => {
  assert.strictEqual(score({ seconds: 100, events: [shabad(0, 10, 1)] }, key).slowestFindS, 50);
});

test('pangtis: share of the time the right one is up, and how late it comes', () => {
  const lines = [
    { verseId: 1, start: 0, end: 10 },
    { verseId: 2, start: 10, end: 20 },
  ];
  const events = [shabad(0, 10, 1), { t: 12, type: 'verse', verseId: 2 }];
  const m = score({ seconds: 100, events }, { ...key, lines });
  assert.strictEqual(m.rightPangtiPct, 90);
});

test('worse beyond the allowance fails, better and equal do not', () => {
  const before = { rightShabadPct: 90, wrongShabadS: 5 };
  const result = (now) => compare(now, before).map((r) => r.result);
  assert.deepStrictEqual(result({ rightShabadPct: 90, wrongShabadS: 5 }), ['same', 'same']);
  assert.deepStrictEqual(result({ rightShabadPct: 95, wrongShabadS: 6.5 }), ['better', 'worse']);
  assert.deepStrictEqual(result({ rightShabadPct: 88.9, wrongShabadS: 5 }), ['worse', 'same']);
});

test('a recording with no numbers yet does not pass', () => {
  assert.strictEqual(compare({ rightShabadPct: 90 }, {})[0].result, 'worse');
});

test('Ardas and katha: when the slide of the right kind goes up, and a Shabad opened during it', () => {
  const talk = [{ kind: 'ardas', start: 50, end: 100 }];
  const slide = (t, kind) => [
    { t, type: 'hold', kind },
    { t, type: 'seeking', visible: true },
  ];
  const during = (...events) => {
    const m = score({ seconds: 100, events: [shabad(0, 10, 1), ...events] }, { ...key, talk });
    return [m.holdAfterS, m.openedInTalkS];
  };
  assert.deepStrictEqual(during(...slide(57, 'ardas')), [7, 0]);
  assert.deepStrictEqual(during(shabad(60, 906, 2), ...slide(70, 'ardas')), [20, 10]);
  assert.deepStrictEqual(during(...slide(57, 'talk')), [50, 0]);
  assert.deepStrictEqual(during(), [50, 0]);
});

test('read Paath: the next pangti before or after it is started', () => {
  const lines = [1, 2, 3].map((n) => ({ verseId: n, start: n * 10, end: n * 10 + 8 }));
  const up = (t, verseId) => ({ t, type: 'verse', verseId });
  const next = (...events) => score({ seconds: 50, events }, { ...key, lines, read: true });
  assert.strictEqual(next(shabad(10, 10, 1), up(19, 2), up(29, 3)).nextPangtiS, -1);
  assert.strictEqual(next(shabad(10, 10, 1), up(20.5, 2), up(30.5, 3)).nextPangtiS, 0.5);
  assert.strictEqual(next(shabad(10, 10, 1)).nextPangtiS, null);
});

test('the next pangti must come up when the setting says: later and sooner both fail', () => {
  const result = (s) => compare({ nextPangtiS: s }, { nextPangtiS: -1 })[0].result;
  assert.deepStrictEqual([-1, -1.2, -1.5, -0.5, null].map(result), [
    'same',
    'slightly worse, allowed',
    'worse',
    'worse',
    'worse',
  ]);
});
