// Early pangti change (follower2 setEarlyChange): the choice in the Autopilot menu. No speech
// model here: decide() is given heard letters directly. Lines are everyday words (names of days and months), never
// Gurbani.
const test = require('node:test');
const assert = require('node:assert');
const {
  FollowerV2,
  heardUnits,
  setEarlyChange,
  setPaathSung,
  earlyChange,
} = require('./follower2');

const LINES = [
  'ਸੋਮਵਾਰ ਮੰਗਲਵਾਰ ਬੁੱਧਵਾਰ ਵੀਰਵਾਰ ਐਤਵਾਰ',
  'ਜਨਵਰੀ ਫਰਵਰੀ ਮਾਰਚ ਅਪ੍ਰੈਲ ਮਈ',
  'ਜੂਨ ਜੁਲਾਈ ਅਗਸਤ ਸਤੰਬਰ ਅਕਤੂਬਰ',
].map((text, i) => ({ verseId: 100 + i, text, words: text.split(' ') }));
const make = (opts = {}) => {
  const f = new FollowerV2(null, LINES, { startAt: true, startLine: 0, ...opts });
  return f;
};
const hear = (f, s) => f.decide(heardUnits(s.replace(/ /g, '')));

test.afterEach(() => setEarlyChange(0));

test('off by default, and only 1 or 2 turn it on', () => {
  assert.strictEqual(earlyChange(), 0);
  assert.strictEqual(setEarlyChange(1), 1);
  assert.strictEqual(setEarlyChange(2), 2);
  assert.strictEqual(setEarlyChange(7), 0);
  assert.strictEqual(setEarlyChange('x'), 0);
});

test('Normal: the pangti stays until the next one is started', () => {
  const f = make();
  assert.strictEqual(hear(f, 'ਸੋਮਵਾਰ ਮੰਗਲਵਾਰ').lineIndex, 0);
  assert.strictEqual(hear(f, 'ਸੋਮਵਾਰ ਮੰਗਲਵਾਰ ਬੁੱਧਵਾਰ ਵੀਰਵਾਰ ਐਤਵਾਰ').lineIndex, 0);
  assert.strictEqual(hear(f, 'ਬੁੱਧਵਾਰ ਵੀਰਵਾਰ ਐਤਵਾਰ ਜਨ').lineIndex, 1);
});

test('Early: the next pangti goes up during the last word', () => {
  setEarlyChange(1);
  const f = make();
  assert.strictEqual(hear(f, 'ਸੋਮਵਾਰ ਮੰਗਲਵਾਰ').lineIndex, 0);
  assert.strictEqual(hear(f, 'ਸੋਮਵਾਰ ਮੰਗਲਵਾਰ ਬੁੱਧਵਾਰ ਵੀਰਵਾਰ').lineIndex, 0);
  const r = hear(f, 'ਸੋਮਵਾਰ ਮੰਗਲਵਾਰ ਬੁੱਧਵਾਰ ਵੀਰਵਾਰ ਐਤ');
  assert.strictEqual(r.lineIndex, 1);
  assert.strictEqual(r.verseId, 101);
  // its last word is still being heard: the new pangti stands
  assert.strictEqual(hear(f, 'ਮੰਗਲਵਾਰ ਬੁੱਧਵਾਰ ਵੀਰਵਾਰ ਐਤਵਾਰ').lineIndex, 1);
  assert.strictEqual(hear(f, 'ਵੀਰਵਾਰ ਐਤਵਾਰ ਜਨਵਰੀ ਫਰਵਰੀ').lineIndex, 1);
  assert.strictEqual(f.ant, null);
});

test('Earliest: the next pangti goes up during the last two words', () => {
  setEarlyChange(2);
  const f = make();
  assert.strictEqual(hear(f, 'ਸੋਮਵਾਰ ਮੰਗਲਵਾਰ ਬੁੱਧਵਾਰ').lineIndex, 0);
  assert.strictEqual(hear(f, 'ਸੋਮਵਾਰ ਮੰਗਲਵਾਰ ਬੁੱਧਵਾਰ ਵੀਰ').lineIndex, 1);
});

test('a pangti is not left before a fix inside it', () => {
  setEarlyChange(1);
  const f = make();
  // first thing heard is already its last word: no earlier fix inside this pangti
  assert.strictEqual(hear(f, 'ਵੀਰਵਾਰ ਐਤਵਾਰ').lineIndex, 0);
});

test('the reader reads the pangti again: back to it', () => {
  setEarlyChange(1);
  const f = make();
  hear(f, 'ਸੋਮਵਾਰ ਮੰਗਲਵਾਰ');
  assert.strictEqual(hear(f, 'ਸੋਮਵਾਰ ਮੰਗਲਵਾਰ ਬੁੱਧਵਾਰ ਵੀਰਵਾਰ ਐਤ').lineIndex, 1);
  // the reader goes on reading it again, window after window: back to it while it is still being read
  // (a step back of one pangti must persist backDwell1 = 8 windows)
  const again = [
    'ਵੀਰਵਾਰ ਐਤਵਾਰ ਸੋਮਵਾਰ',
    'ਐਤਵਾਰ ਸੋਮਵਾਰ ਮੰ',
    'ਐਤਵਾਰ ਸੋਮਵਾਰ ਮੰਗਲ',
    'ਸੋਮਵਾਰ ਮੰਗਲਵਾਰ',
    'ਸੋਮਵਾਰ ਮੰਗਲਵਾਰ ਬੁੱ',
    'ਸੋਮਵਾਰ ਮੰਗਲਵਾਰ ਬੁੱਧ',
    'ਸੋਮਵਾਰ ਮੰਗਲਵਾਰ ਬੁੱਧਵਾਰ',
    'ਮੰਗਲਵਾਰ ਬੁੱਧਵਾਰ',
    'ਮੰਗਲਵਾਰ ਬੁੱਧਵਾਰ ਵੀ',
  ];
  let r = null;
  again.forEach((s) => {
    r = hear(f, s) || r;
  });
  assert.strictEqual(r && r.lineIndex, 0);
});

test('a sung Bani is never changed early', () => {
  setEarlyChange(2);
  const f = make({ baniId: 90 });
  hear(f, 'ਸੋਮਵਾਰ ਮੰਗਲਵਾਰ');
  assert.strictEqual(hear(f, 'ਸੋਮਵਾਰ ਮੰਗਲਵਾਰ ਬੁੱਧਵਾਰ ਵੀਰਵਾਰ ਐਤਵਾਰ').lineIndex, 0);
});

test('a Bani sung as kirtan just now is not changed early, and is again once it is read', () => {
  const heard = () => {
    const f = make();
    hear(f, 'ਸੋਮਵਾਰ ਮੰਗਲਵਾਰ');
    return hear(f, 'ਸੋਮਵਾਰ ਮੰਗਲਵਾਰ ਬੁੱਧਵਾਰ ਵੀਰਵਾਰ ਐਤਵਾਰ').lineIndex;
  };
  setEarlyChange(2);
  setPaathSung(true);
  assert.strictEqual(heard(), 0);
  setPaathSung(false);
  assert.strictEqual(heard(), 1);
});

test('the last pangti has nothing after it', () => {
  setEarlyChange(1);
  const f = make({ startLine: 2 });
  hear(f, 'ਜੂਨ ਜੁਲਾਈ');
  assert.strictEqual(hear(f, 'ਜੂਨ ਜੁਲਾਈ ਅਗਸਤ ਸਤੰਬਰ ਅਕਤੂਬਰ').lineIndex, 2);
});

test('Aarti is never changed early', () => {
  setEarlyChange(2);
  const f = make({ baniId: 22 });
  hear(f, 'ਸੋਮਵਾਰ ਮੰਗਲਵਾਰ');
  assert.strictEqual(hear(f, 'ਸੋਮਵਾਰ ਮੰਗਲਵਾਰ ਬੁੱਧਵਾਰ ਵੀਰਵਾਰ ਐਤ').lineIndex, 0);
});

test('Akhand Paath follows exactly as with the choice at Normal', () => {
  const heard = [
    'ਸੋਮਵਾਰ ਮੰਗਲਵਾਰ',
    'ਸੋਮਵਾਰ ਮੰਗਲਵਾਰ ਬੁੱਧਵਾਰ ਵੀਰਵਾਰ',
    'ਮੰਗਲਵਾਰ ਬੁੱਧਵਾਰ ਵੀਰਵਾਰ ਐਤ',
    'ਬੁੱਧਵਾਰ ਵੀਰਵਾਰ ਐਤਵਾਰ',
    'ਵੀਰਵਾਰ ਐਤਵਾਰ ਜਨ',
    'ਐਤਵਾਰ ਜਨਵਰੀ ਫਰਵਰੀ ਮਾਰਚ',
    'ਫਰਵਰੀ ਮਾਰਚ ਅਪ੍ਰੈਲ ਮ',
  ];
  const run = (level) => {
    setEarlyChange(level);
    const f = make({ akhand: true });
    return heard.map((s) => {
      const r = hear(f, s);
      return r ? r.lineIndex : null;
    });
  };
  const normal = run(0);
  assert.deepStrictEqual(run(1), normal);
  assert.deepStrictEqual(run(2), normal);
  assert.strictEqual(make({ akhand: true }).ant, null);
});

// ---- more reading cases (everyday words only) ----
const mk = (texts, opts = {}) =>
  new FollowerV2(
    null,
    texts.map((text, i) => ({ verseId: 100 + i, text, words: text.split(' ') })),
    { startAt: true, startLine: 0, ...opts },
  );
const shown = (level, texts, heard, opts) => {
  setEarlyChange(level);
  const f = mk(texts, opts);
  const out = heard.map((s) => {
    const r = hear(f, s);
    return r ? r.lineIndex : null;
  });
  return { out, f };
};

test('short pangtis that end in the same word: one step at a time, never two', () => {
  const texts = ['ਸੋਮ ਆਇਆ', 'ਮੰਗਲ ਆਇਆ', 'ਬੁੱਧ ਆਇਆ', 'ਵੀਰ ਆਇਆ'];
  const heard = [
    'ਸੋਮ',
    'ਸੋਮ ਆਇ',
    'ਸੋਮ ਆਇਆ',
    'ਸੋਮ ਆਇਆ',
    'ਆਇਆ ਮੰ',
    'ਆਇਆ ਮੰਗਲ',
    'ਮੰਗਲ ਆਇ',
    'ਮੰਗਲ ਆਇਆ',
    'ਆਇਆ ਬੁੱਧ',
  ];
  assert.deepStrictEqual(shown(0, texts, heard).out, [0, 0, 0, 0, 0, 1, 1, 1, 2]);
  [1, 2].forEach((level) => {
    const { out } = shown(level, texts, heard);
    assert.deepStrictEqual(out, [0, 1, 1, 1, 1, 1, 2, 2, 2]);
    out.reduce((a, b) => {
      assert.ok(b - a <= 1, 'never two pangtis in one step');
      return b;
    });
  });
});

test('the same pangti written twice in a row: each reading moves one pangti', () => {
  const texts = ['ਸੋਮਵਾਰ ਮੰਗਲਵਾਰ ਬੁੱਧਵਾਰ', 'ਸੋਮਵਾਰ ਮੰਗਲਵਾਰ ਬੁੱਧਵਾਰ', 'ਜਨਵਰੀ ਫਰਵਰੀ ਮਾਰਚ ਅਪ੍ਰੈਲ'];
  const heard = [
    'ਸੋਮਵਾਰ ਮੰਗਲ',
    'ਸੋਮਵਾਰ ਮੰਗਲਵਾਰ ਬੁੱਧ',
    'ਸੋਮਵਾਰ ਮੰਗਲਵਾਰ ਬੁੱਧਵਾਰ',
    'ਬੁੱਧਵਾਰ ਸੋਮਵਾਰ ਮੰਗਲ',
    'ਸੋਮਵਾਰ ਮੰਗਲਵਾਰ ਬੁੱਧ',
    'ਮੰਗਲਵਾਰ ਬੁੱਧਵਾਰ ਜਨ',
    'ਬੁੱਧਵਾਰ ਜਨਵਰੀ ਫਰਵਰੀ',
  ];
  assert.deepStrictEqual(shown(0, texts, heard).out, [0, 0, 0, 1, 1, 2, 2]);
  assert.deepStrictEqual(shown(1, texts, heard).out, [0, 1, 1, 1, 2, 2, 2]);
  assert.deepStrictEqual(shown(2, texts, heard).out, [0, 1, 1, 1, 2, 2, 2]);
});

test('one-word and two-word pangtis are followed in order', () => {
  const texts = ['ਸੋਮਵਾਰ ਮੰਗਲਵਾਰ ਬੁੱਧਵਾਰ ਵੀਰਵਾਰ', 'ਜਨਵਰੀ', 'ਜੂਨ ਜੁਲਾਈ', 'ਅਗਸਤ ਸਤੰਬਰ ਅਕਤੂਬਰ ਨਵੰਬਰ'];
  const heard = [
    'ਸੋਮਵਾਰ ਮੰਗਲ',
    'ਮੰਗਲਵਾਰ ਬੁੱਧਵਾਰ ਵੀਰ',
    'ਬੁੱਧਵਾਰ ਵੀਰਵਾਰ',
    'ਵੀਰਵਾਰ ਜਨ',
    'ਵੀਰਵਾਰ ਜਨਵਰੀ',
    'ਜਨਵਰੀ ਜੂ',
    'ਜਨਵਰੀ ਜੂਨ',
    'ਜੂਨ ਜੁਲਾ',
    'ਜੂਨ ਜੁਲਾਈ ਅਗ',
    'ਜੁਲਾਈ ਅਗਸਤ ਸਤੰਬਰ',
  ];
  assert.deepStrictEqual(shown(0, texts, heard).out, [0, 0, 0, 1, 1, 2, 2, 2, 3, 3]);
  [1, 2].forEach((level) => {
    const { out } = shown(level, texts, heard);
    assert.deepStrictEqual(out, [0, 1, 1, 1, 2, 2, 2, 3, 3, 3]);
    out.reduce((a, b) => {
      assert.ok(b >= a && b - a <= 1);
      return b;
    });
  });
});

test('the reader stops after an early change: the screen does not move on by itself', () => {
  const other = 'ਕਿਤਾਬ ਪੜ੍ਹਨੀ ਚੰਗੀ ਗੱਲ ਹੈ';
  const heard = ['ਸੋਮਵਾਰ ਮੰਗਲਵਾਰ', 'ਸੋਮਵਾਰ ਮੰਗਲਵਾਰ ਬੁੱਧਵਾਰ ਵੀਰਵਾਰ ਐਤ', ...Array(14).fill(other)];
  [1, 2].forEach((level) => {
    const { out } = shown(
      level,
      LINES.map((l) => l.text),
      heard,
    );
    assert.strictEqual(out[1], 1);
    assert.ok(
      out.slice(2).every((x) => x === null || x <= 1),
      'never past the next pangti',
    );
  });
});

test('the choice can change while a Bani is being read', () => {
  setEarlyChange(1);
  const f = make();
  assert.strictEqual(hear(f, 'ਸੋਮਵਾਰ ਮੰਗਲਵਾਰ').lineIndex, 0);
  setEarlyChange(0);
  assert.strictEqual(hear(f, 'ਸੋਮਵਾਰ ਮੰਗਲਵਾਰ ਬੁੱਧਵਾਰ ਵੀਰਵਾਰ ਐਤ').lineIndex, 0);
  setEarlyChange(2);
  assert.strictEqual(hear(f, 'ਬੁੱਧਵਾਰ ਵੀਰਵਾਰ ਐਤਵਾਰ').lineIndex, 1);
});

test('the reader skips a pangti after an early change: the screen goes where the reader is', () => {
  const heard = [
    'ਸੋਮਵਾਰ ਮੰਗਲਵਾਰ',
    'ਸੋਮਵਾਰ ਮੰਗਲਵਾਰ ਬੁੱਧਵਾਰ ਵੀਰਵਾਰ ਐਤ',
    'ਐਤਵਾਰ ਜੂਨ ਜੁਲਾਈ',
    'ਜੂਨ ਜੁਲਾਈ ਅਗਸਤ',
    'ਜੁਲਾਈ ਅਗਸਤ ਸਤੰਬਰ',
  ];
  const texts = LINES.map((l) => l.text);
  assert.deepStrictEqual(shown(0, texts, heard).out, [0, 0, 2, 2, 2]);
  [1, 2].forEach((level) => {
    const { out, f } = shown(level, texts, heard);
    assert.deepStrictEqual(out, [0, 1, 2, 2, 2]);
    assert.strictEqual(f.ant, null);
  });
});

test('very little heard: nothing breaks and nothing is changed early', () => {
  const texts = LINES.map((l) => l.text);
  const heard = ['', 'ਸ', 'ਐਤ'];
  const normal = shown(0, texts, heard).out;
  assert.deepStrictEqual(shown(1, texts, heard).out, normal);
  assert.deepStrictEqual(shown(2, texts, heard).out, normal);
});

test('a whole reading, window by window: never behind Normal, never more than one pangti ahead of the reader', () => {
  const pool = [
    'ਸੋਮਵਾਰ',
    'ਮੰਗਲਵਾਰ',
    'ਬੁੱਧਵਾਰ',
    'ਵੀਰਵਾਰ',
    'ਸ਼ੁੱਕਰਵਾਰ',
    'ਸ਼ਨੀਵਾਰ',
    'ਐਤਵਾਰ',
    'ਜਨਵਰੀ',
    'ਫਰਵਰੀ',
    'ਮਾਰਚ',
    'ਅਪ੍ਰੈਲ',
    'ਮਈ',
    'ਜੂਨ',
    'ਜੁਲਾਈ',
    'ਅਗਸਤ',
    'ਸਤੰਬਰ',
    'ਅਕਤੂਬਰ',
    'ਨਵੰਬਰ',
    'ਦਸੰਬਰ',
    'ਲਾਲ',
    'ਪੀਲਾ',
    'ਨੀਲਾ',
    'ਹਰਾ',
    'ਚਿੱਟਾ',
  ];
  let seed = 7;
  const rnd = (n) => {
    seed = (seed * 1103515245 + 12345) % 2147483648;
    return seed % n;
  };
  for (let trial = 0; trial < 20; trial += 1) {
    const texts = [];
    for (let i = 0; i < 12; i += 1) {
      const n = 2 + rnd(6);
      const w = [];
      while (w.length < n) w.push(pool[rnd(pool.length)]);
      texts.push(w.join(' '));
    }
    // the reader says every word in order; each window holds the last few words, the newest one part-said or whole
    const said = [];
    texts.forEach((t, li) => t.split(' ').forEach((w) => said.push({ w, li })));
    const heard = [];
    const at = [];
    for (let i = 0; i < said.length; i += 1) {
      const back = said.slice(Math.max(0, i - 3), i).map((x) => x.w);
      const cps = Array.from(said[i].w);
      heard.push(
        [...back, cps.slice(0, Math.max(2, Math.ceil(cps.length / 2))).join('')].join(' '),
      );
      at.push(said[i].li);
      heard.push([...back, said[i].w].join(' '));
      at.push(said[i].li);
    }
    const n0 = shown(0, texts, heard).out;
    [1, 2].forEach((level) => {
      const { out } = shown(level, texts, heard);
      out.forEach((x, i) => {
        if (x === null) return;
        assert.ok(
          x <= at[i] + 1,
          `trial ${trial} level ${level} window ${i}: shows ${x}, reader on ${at[i]}`,
        );
        if (n0[i] !== null)
          assert.ok(x >= n0[i], `trial ${trial} level ${level} window ${i}: behind Normal`);
      });
    });
  }
});

// ---- cases from the independent review (everyday words only) ----
const D = [
  'ਸੋਮਵਾਰ ਮੰਗਲਵਾਰ ਬੁੱਧਵਾਰ ਵੀਰਵਾਰ ਐਤਵਾਰ',
  'ਲਾਲ ਪੀਲਾ ਨੀਲਾ ਹਰਾ ਚਿੱਟਾ',
  'ਜੂਨ ਜੁਲਾਈ ਅਗਸਤ ਸਤੰਬਰ ਅਕਤੂਬਰ',
  'ਇੱਕ ਦੋ ਤਿੰਨ ਚਾਰ ਪੰਜ ਛੇ ਸੱਤ',
];
const li = (r) => (r ? r.lineIndex : null);
const early01 = (f) => {
  hear(f, 'ਸੋਮਵਾਰ ਮੰਗਲਵਾਰ');
  assert.strictEqual(li(hear(f, 'ਸੋਮਵਾਰ ਮੰਗਲਵਾਰ ਬੁੱਧਵਾਰ ਵੀਰਵਾਰ ਐਤ')), 1);
  assert.strictEqual(f.ant, 0);
};
test('[F] only the three stops exist: 3, -1, 2.5 are Normal', () => {
  [3, -1, 2.5, 4, null, undefined].forEach((x) => assert.strictEqual(setEarlyChange(x), 0));
});

test('[I] a poor match that happens to end on the last word does not change the pangti', () => {
  setEarlyChange(1);
  const f = mk(D);
  hear(f, 'ਸੋਮਵਾਰ ਮੰਗਲਵਾਰ'); // a fix inside the pangti
  // six other letters, then five of its own up to the start of its last word: fits 0.45 per letter,
  // enough to stay on the pangti (0.35) but under what an early change needs (0.5)
  const r = hear(f, 'ਕਖਗਘਚਛ ਵਾਰ ਐਤ');
  assert.strictEqual(li(r), 0);
  assert.ok(r.confidence >= 0.35 && r.confidence < 0.5);
});

test('[J] the sevadaar moves the screen after an early change: nothing of it is kept', () => {
  setEarlyChange(1);
  const f = mk(D);
  early01(f);
  assert.ok(f.seek(2));
  assert.strictEqual(f.ant, null);
  // the reader is heard again in the second half of pangti 0: back by the usual rule (4 windows)
  let last = 2;
  for (let i = 0; i < 6; i += 1) {
    const r = hear(f, 'ਸੋਮਵਾਰ ਮੰਗਲਵਾਰ ਬੁੱਧਵਾਰ ਵੀਰਵਾਰ');
    if (r) last = r.lineIndex;
  }
  assert.strictEqual(last, 0);
});

test('[K/L/M] a back move, a far jump and letting go all forget the pangti left early', () => {
  // back move: the reader reads pangti 0 again from its start
  setEarlyChange(1);
  let f = mk(D);
  early01(f);
  let last = 1;
  for (let i = 0; i < 10; i += 1) {
    const r = hear(f, 'ਸੋਮਵਾਰ ਮੰਗ');
    if (r) last = r.lineIndex;
  }
  assert.strictEqual(last, 0);
  assert.strictEqual(f.ant, null);
  // letting go: nothing of this text is heard any more
  f = mk(D);
  early01(f);
  let r;
  for (let i = 0; i < 30 && !(r && r.verseIndex === -1); i += 1)
    r = hear(f, 'ਕਿਤਾਬ ਪੜ੍ਹਨੀ ਚੰਗੀ ਗੱਲ ਹੈ');
  assert.strictEqual(r && r.verseIndex, -1);
  assert.strictEqual(f.ant, null);
  // far jump: 12 pangtis on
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
  f = mk(many);
  early01(f);
  last = 1;
  for (let i = 0; i < 8; i += 1) {
    r = hear(f, 'ਉੱਤਰ ਦੱਖਣ ਪੂਰਬ');
    if (r) last = r.lineIndex;
  }
  assert.strictEqual(last, 11);
  assert.strictEqual(f.ant, null);
});

test('[N] a row with nothing said (a divider) is passed over by an early change', () => {
  setEarlyChange(1);
  const f = mk([D[0], '❁', D[1]]);
  hear(f, 'ਸੋਮਵਾਰ ਮੰਗਲਵਾਰ');
  assert.strictEqual(li(hear(f, 'ਸੋਮਵਾਰ ਮੰਗਲਵਾਰ ਬੁੱਧਵਾਰ ਵੀਰਵਾਰ ਐਤ')), 2);
});

test('[O] after an early change the old pangti read again from its start brings it back; its end alone does not', () => {
  setEarlyChange(1);
  let f = mk(D);
  early01(f);
  // its second half goes on being heard: the new pangti stands, however long
  for (let i = 0; i < 8; i += 1) assert.strictEqual(li(hear(f, 'ਮੰਗਲਵਾਰ ਬੁੱਧਵਾਰ ਵੀਰਵਾਰ ਐਤਵਾਰ')), 1);
  assert.strictEqual(f.ant, 0);
  // its first half heard again (the pangti itself still left early): back after the 8 windows a step
  // back of one pangti needs (backDwell1), not sooner
  f = mk(D);
  early01(f);
  const got = [];
  for (let i = 0; i < 8; i += 1) got.push(li(hear(f, 'ਐਤਵਾਰ ਸੋਮਵਾਰ ਮੰ')));
  assert.strictEqual(got[6], null);
  assert.strictEqual(got[7], 0);
});

test('[P] Akhand Paath takes nothing over from a read follower that had left a pangti early', () => {
  setEarlyChange(1);
  const f = mk(D, { baniId: 2 });
  early01(f);
  const g = mk(D, { akhand: true });
  g.adopt(f, 1);
  const fresh = mk(D, { akhand: true, startLine: 1 });
  const a = [];
  const b = [];
  for (let i = 0; i < 8; i += 1) {
    a.push(li(hear(g, 'ਸੋਮਵਾਰ ਮੰਗਲਵਾਰ ਬੁੱਧਵਾਰ ਵੀਰਵਾਰ')));
    b.push(li(hear(fresh, 'ਸੋਮਵਾਰ ਮੰਗਲਵਾਰ ਬੁੱਧਵਾਰ ਵੀਰਵਾਰ')));
  }
  assert.deepStrictEqual(a, b);
});

test('[runaway] short pangtis ending in the same word: silence after one never moves the screen on', () => {
  const texts = [
    'ਸੋਮ ਸ਼ਨੀਵਾਰ',
    'ਮੰਗਲ ਸ਼ਨੀਵਾਰ',
    'ਬੁੱਧ ਸ਼ਨੀਵਾਰ',
    'ਵੀਰ ਸ਼ਨੀਵਾਰ',
    'ਐਤ ਸ਼ਨੀਵਾਰ',
    'ਜੂਨ ਸ਼ਨੀਵਾਰ',
    'ਜਨਵਰੀ ਫਰਵਰੀ ਅਪ੍ਰੈਲ ਅਗਸਤ',
  ];
  // pangti 0 and 1 are read, then nothing: older letters leave the window, the last word stays
  const heard = [
    'ਸੋਮ ਸ਼ਨੀ',
    'ਸੋਮ ਸ਼ਨੀਵਾਰ ਮੰਗ',
    'ਸੋਮ ਸ਼ਨੀਵਾਰ ਮੰਗਲ ਸ਼ਨੀ',
    'ਸੋਮ ਸ਼ਨੀਵਾਰ ਮੰਗਲ ਸ਼ਨੀਵਾਰ',
    'ਸ਼ਨੀਵਾਰ ਮੰਗਲ ਸ਼ਨੀਵਾਰ',
    'ਮੰਗਲ ਸ਼ਨੀਵਾਰ',
    'ਗਲ ਸ਼ਨੀਵਾਰ',
    'ਸ਼ਨੀਵਾਰ',
    'ਸ਼ਨੀਵਾਰ',
    'ਸ਼ਨੀਵਾਰ',
    'ਸ਼ਨੀਵਾਰ',
  ];
  [1, 2].forEach((level) => {
    setEarlyChange(level);
    const f = mk(texts);
    let onScreen = 0;
    heard.forEach((s) => {
      const r = hear(f, s);
      if (r) onScreen = r.lineIndex;
      assert.ok(
        onScreen <= 2,
        `level ${level}: shows pangti ${onScreen}, the reader never got past pangti 1`,
      );
    });
  });
});
