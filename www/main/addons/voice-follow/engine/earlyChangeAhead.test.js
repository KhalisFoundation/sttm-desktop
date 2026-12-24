// Early pangti change: the screen is never two pangtis ahead of the reader; back moves, far jumps and screen moves by the
// sevadaar forget the pangti left early. Everyday words only (days, months, colours, numbers), never Gurbani.
const test = require('node:test');
const assert = require('node:assert');
const {
  FollowerV2,
  heardUnits,
  setEarlyChange,
  setEarlyStop,
  earlyChange,
  earlyWaiting,
} = require('./follower2');

const mk = (texts, opts = {}) =>
  new FollowerV2(
    null,
    texts.map((text, i) => ({ verseId: 100 + i, text, words: text.split(' ') })),
    { startAt: true, startLine: 0, ...opts },
  );
const hear = (f, s) => f.decide(heardUnits(s.replace(/ /g, '')));
test.afterEach(() => setEarlyChange(0));

// The reader says every pangti in order; each window holds the last `size` letters said, `step` new ones a window.
// Returns, per window, the pangti the reader is on and the pangti shown.
const readThrough = (texts, level, size, step) => {
  const said = [];
  texts.forEach((t, line) =>
    Array.from(t.replace(/ /g, '')).forEach((ch) => said.push({ ch, line })),
  );
  setEarlyChange(level);
  const f = mk(texts);
  const out = [];
  let shown = 0;
  for (let e = step; e <= said.length; e += step) {
    const r = hear(
      f,
      said
        .slice(Math.max(0, e - size), e)
        .map((x) => x.ch)
        .join(''),
    );
    if (r && r.lineIndex != null) shown = r.lineIndex;
    out.push({ reader: said[e - 1].line, shown });
  }
  return out;
};

test('two short pangtis in turn: the screen is never two pangtis ahead of the reader', () => {
  const texts = [
    'ਸੋਮ ਸ਼ਨੀਵਾਰ',
    'ਲਾਲ ਚਿੱਟਾ',
    'ਸੋਮ ਸ਼ਨੀਵਾਰ',
    'ਲਾਲ ਚਿੱਟਾ',
    'ਸੋਮ ਸ਼ਨੀਵਾਰ',
    'ਲਾਲ ਚਿੱਟਾ',
    'ਸੋਮ ਸ਼ਨੀਵਾਰ',
    'ਲਾਲ ਚਿੱਟਾ',
    'ਜਨਵਰੀ ਫਰਵਰੀ ਅਪ੍ਰੈਲ ਅਗਸਤ',
  ];
  [
    [40, 3],
    [40, 1],
    [25, 2],
  ].forEach(([size, step]) => {
    readThrough(texts, 0, size, step).forEach((w) => assert.ok(w.shown - w.reader <= 1, 'Normal'));
    [1, 2].forEach((level) =>
      readThrough(texts, level, size, step).forEach((w, i) =>
        assert.ok(
          w.shown - w.reader <= 1,
          `level ${level}, window ${i} (${size}/${step}): shows ${w.shown}, reader on ${w.reader}`,
        ),
      ),
    );
  });
});

test('the same short pangti written many times: the screen is never two pangtis ahead of the reader', () => {
  const texts = [...Array(7).fill('ਸੋਮ ਸ਼ਨੀਵਾਰ'), 'ਜਨਵਰੀ ਫਰਵਰੀ ਅਪ੍ਰੈਲ ਅਗਸਤ'];
  [1, 2].forEach((level) =>
    readThrough(texts, level, 40, 1).forEach((w, i) =>
      assert.ok(
        w.shown - w.reader <= 1,
        `level ${level}, window ${i}: shows ${w.shown}, reader on ${w.reader}`,
      ),
    ),
  );
});

// Heard with mistakes (letters dropped or exchanged in what is HEARD only), short three-word pangtis that share
// their last two words. Seeded, so every run hears the same.
test('short pangtis sharing their last two words, heard with mistakes: never two pangtis ahead of the reader', () => {
  const words =
    'ਸੋਮ ਮੰਗਲ ਬੁੱਧ ਵੀਰ ਐਤ ਜੂਨ ਮਾਘ ਚੇਤ ਜੇਠ ਹਾੜ ਪੋਹ ਮਈ ਮਾਰਚ ਫੱਗਣ ਸਾਵਣ ਅੱਸੂ ਕੱਤਕ ਉੱਤਰ ਦੱਖਣ ਪੂਰਬ ਪੱਛਮ ਸਵੇਰ ਸ਼ਾਮ ਰਾਤ ਲਾਲ ਹਰਾ ਪੀਲਾ ਨੀਲਾ ਕਾਲਾ ਚਿੱਟਾ ਇੱਕ ਦੋ ਤਿੰਨ ਚਾਰ ਪੰਜ ਛੇ ਸੱਤ ਅੱਠ ਨੌਂ ਦਸ'.split(
      ' ',
    );
  const letters = Array.from('ਕਖਗਚਜਟਡਤਦਨਪਬਮਰਲਵਸਹ');
  [92, 107, 164, 194, 263, 267, 299, 344, 395, 1, 2, 3, 4, 5, 6].forEach((trial) => {
    let seed = 1000 + trial;
    const rnd = (n) => {
      seed = (seed * 1103515245 + 12345) % 2147483648;
      return seed % n;
    };
    const pool = words.slice();
    for (let i = pool.length - 1; i > 0; i -= 1) {
      const j = rnd(i + 1);
      [pool[i], pool[j]] = [pool[j], pool[i]];
    }
    const shared = [pool.pop(), pool.pop()];
    const texts = [];
    for (let i = 0; i < 12; i += 1) texts.push([pool.pop(), shared[0], shared[1]].join(' '));
    texts.push('ਜਨਵਰੀ ਫਰਵਰੀ ਅਪ੍ਰੈਲ ਅਗਸਤ');
    const said = [];
    texts.forEach((t, line) =>
      Array.from(t.replace(/ /g, '')).forEach((ch) => said.push({ ch, line })),
    );
    const size = [30, 40, 50][trial % 3];
    const step = 1 + (trial % 3);
    const rate = [8, 15, 25][trial % 3];
    const windows = [];
    for (let e = step; e <= said.length; e += step) {
      const heard = said
        .slice(Math.max(0, e - size), e)
        .map((x) => {
          const k = rnd(100);
          if (k < rate / 2) return '';
          if (k < rate && /[\u0A15-\u0A39]/.test(x.ch)) return letters[rnd(letters.length)];
          return x.ch;
        })
        .join('');
      windows.push({ heard, reader: said[e - 1].line });
    }
    [0, 1, 2].forEach((level) => {
      setEarlyChange(level);
      const f = mk(texts);
      let shown = 0;
      windows.forEach((w, i) => {
        if (heardUnits(w.heard).length < 4) return;
        const r = hear(f, w.heard);
        if (r && r.lineIndex != null) shown = r.lineIndex;
        assert.ok(
          shown - w.reader <= 1,
          `trial ${trial}, level ${level}, window ${i}: shows ${shown}, reader on ${w.reader}`,
        );
      });
    });
  });
});

const D = [
  'ਸੋਮਵਾਰ ਮੰਗਲਵਾਰ ਬੁੱਧਵਾਰ ਵੀਰਵਾਰ ਐਤਵਾਰ',
  'ਲਾਲ ਪੀਲਾ ਨੀਲਾ ਹਰਾ ਚਿੱਟਾ',
  'ਜੂਨ ਜੁਲਾਈ ਅਗਸਤ ਸਤੰਬਰ ਅਕਤੂਬਰ',
  'ਇੱਕ ਦੋ ਤਿੰਨ ਚਾਰ ਪੰਜ ਛੇ ਸੱਤ',
];
const early01 = (f) => {
  hear(f, 'ਸੋਮਵਾਰ ਮੰਗਲਵਾਰ');
  hear(f, 'ਸੋਮਵਾਰ ਮੰਗਲਵਾਰ ਬੁੱਧਵਾਰ ਵੀਰਵਾਰ ਐਤ');
  assert.strictEqual(f.cur, 1);
  assert.strictEqual(f.ant, 0);
};

test('[U] the sevadaar moves the screen away and back: the pangti needs a fix inside it afresh', () => {
  setEarlyChange(1);
  const f = mk(D, { startLine: 1 });
  hear(f, 'ਲਾਲ ਪੀਲਾ'); // a fix inside pangti 1
  f.seek(2);
  f.seek(1);
  const r = hear(f, 'ਹਰਾ ਚਿੱਟਾ'); // the first thing heard after that is already its last word
  assert.strictEqual(r && r.lineIndex, 1);
});

test('[K] on the very window of a back move the pangti left early is forgotten', () => {
  setEarlyChange(1);
  const f = mk(D);
  early01(f);
  let moved = false;
  for (let i = 0; i < 10 && !moved; i += 1) {
    hear(f, 'ਸੋਮਵਾਰ ਮੰਗ');
    moved = f.cur === 0;
  }
  assert.ok(moved);
  assert.strictEqual(f.ant, null);
});

test('[L] on the very window of a far jump the pangti left early is forgotten', () => {
  setEarlyChange(1);
  const many = D.concat([
    'ਅੱਠ ਨੌਂ ਦਸ ਗਿਆਰਾਂ ਬਾਰਾਂ',
    'ਕਾਲਾ ਗੁਲਾਬੀ ਸੰਤਰੀ ਜਾਮਨੀ',
    'ਤੇਰਾਂ ਚੌਦਾਂ ਪੰਦਰਾਂ ਸੋਲਾਂ',
    'ਮਾਘ ਫੱਗਣ ਚੇਤ ਵਿਸਾਖ ਜੇਠ',
    'ਹਾੜ ਸਾਵਣ ਭਾਦੋਂ ਅੱਸੂ ਕੱਤਕ',
    'ਮੱਘਰ ਪੋਹ ਸਵੇਰ ਦੁਪਹਿਰ ਸ਼ਾਮ',
    'ਨਵੰਬਰ ਦਸੰਬਰ ਸ਼ੁੱਕਰਵਾਰ ਸ਼ਨੀਵਾਰ',
    'ਉੱਤਰ ਦੱਖਣ ਪੂਰਬ ਪੱਛਮ',
  ]);
  const f = mk(many);
  early01(f);
  let moved = false;
  for (let i = 0; i < 8 && !moved; i += 1) {
    hear(f, 'ਉੱਤਰ ਦੱਖਣ ਪੂਰਬ');
    moved = f.cur === 11;
  }
  assert.ok(moved);
  assert.strictEqual(f.ant, null);
});

// Round 3 proposed tests (verification #1): append to earlyChangeAhead.test.js (uses its mk, hear, D).
// Everyday words only (days, months, colours, numbers), never Gurbani.
test('the usual step to the next pangti needs only its first letters, at every stop (a skip needs more)', () => {
  const texts = [
    'ਸੋਮਵਾਰ ਮੰਗਲਵਾਰ ਬੁੱਧਵਾਰ ਵੀਰਵਾਰ ਐਤਵਾਰ',
    'ਲਾਲ ਨੀਲਾ ਹਰਾ ਅਗਸਤ',
    'ਦਸੰਬਰ ਨਵੰਬਰ ਸ਼ੁੱਕਰਵਾਰ',
  ];
  [0, 1, 2].forEach((level) => {
    setEarlyChange(level);
    const f = mk(texts);
    hear(f, 'ਸੋਮਵਾਰ ਮੰਗਲਵਾਰ ਬੁੱਧਵਾਰ');
    // the last word of pangti 0 not heard to its end, then two letters of pangti 1
    hear(f, 'ਵੀਰਵਾਰ ਐਤਵਾ ਲਾ');
    assert.strictEqual(f.cur, 1, `stop ${level}`);
  });
});

test('a pangti reached by the usual step needs a fix inside it of its own before it is left early', () => {
  setEarlyChange(1);
  const f = mk(D);
  hear(f, 'ਸੋਮਵਾਰ ਮੰਗਲਵਾਰ'); // a fix inside pangti 0
  setEarlyChange(0); // pangti 0 is left by the usual step
  hear(f, 'ਵੀਰਵਾਰ ਐਤਵਾਰ ਲਾ');
  assert.strictEqual(f.cur, 1);
  setEarlyChange(1);
  // the first thing heard inside pangti 1 after that is already its last word
  const r = hear(f, 'ਹਰਾ ਚਿੱ');
  assert.strictEqual(r && r.lineIndex, 1);
});

test('the slider has nine stops: Normal is off, each later stop is sooner, anything else is Normal', () => {
  const at = (stop) => [setEarlyStop(stop), earlyChange(), earlyWaiting()];
  assert.deepStrictEqual(
    [0, 1, 2, 3, 4, 5, 6, 7, 8].map((stop) => at(stop)),
    [
      [0, 0, 0],
      [1, 1, 6],
      [2, 1, 4],
      [3, 1, 3],
      [4, 1, 2],
      [5, 1, 1],
      [6, 1, 0],
      [7, 2, 1],
      [8, 2, 0],
    ],
  );
  [9, -1, 'x', null, undefined].forEach((x) => assert.deepStrictEqual(at(x), [0, 0, 0]));
});
