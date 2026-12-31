// node --test: Waheguru Simran heard (simran.js).
const test = require('node:test');
const assert = require('node:assert');
const {
  isWaheguru,
  countSimran,
  fatehIn,
  callIn,
  besideCall,
  callNow,
  fatehLine,
  waheguruLine,
  hasWaheguru,
  mostlyWaheguru,
  simranOver,
  skipAtLock,
  createSimran,
  noteHeard,
  simranStep,
  simranNow,
  simranHeard,
  simranGone,
} = require('./simran');

// What the speech model may output for ਵਾਹਿਗੁਰੂ, built from the word itself (a letter or a vowel
// sign lost, or heard as two words), so that no other spelling of it is written out here.
const W = 'ਵਾਹਿਗੁਰੂ';
const lost = (word, ...marks) => marks.reduce((w, m) => w.replace(m, ''), word);
const twoWords = [W.slice(0, 4), W.slice(4)];

// Stand-ins for other things heard (plain Punjabi, not Gurbani).
const SINGING = 'ਅੱਜ ਸੰਗਤ ਬਹੁਤ ਆਈ ਹੈ ਜੀ';
const SINGING_2 = 'ਲੰਗਰ ਤਿਆਰ ਹੈ ਸਾਰੇ ਛਕ ਕੇ ਜਾਣਾ';

// The recognizer gives a transcript of its last few seconds every half second.
function hear(s, t0, secs, text) {
  const steps = [];
  let t = t0;
  for (; t < t0 + secs * 1000; t += 500) {
    noteHeard(s, t, typeof text === 'function' ? text(t) : text);
    const st = simranStep(s, t);
    if (st) steps.push([st, t]);
  }
  return { t, steps };
}

test('Waheguru as the speech model hears it, and nothing else', () => {
  [
    W,
    lost(W, 'ਿ'),
    W.replace('ਿ', 'ੇ'),
    lost(W, 'ੂ'),
    lost(W, 'ਾ', 'ੂ'),
    lost(W, 'ਗ', 'ੂ'),
  ].forEach((w) => assert.ok(isWaheguru(w), w));
  ['ਗੁਰੂ', 'ਵਾਹੁ', 'ਸਤਿਗੁਰੂ', 'ਗੁਰਪੁਰਿ', 'ਵਾਹਿਗੁਰੂਵਾਹਿਗੁਰੂ'].forEach((w) =>
    assert.ok(!isWaheguru(w), w),
  );
  assert.deepStrictEqual(countSimran([...twoWords, W, 'ਜੀਉ']), { hits: 2, total: 3 });
});

test('Simran for about 10 s: start; stopped for 10 s: end', () => {
  const s = createSimran();
  let r = hear(s, 0, 30, 'ਵਾਹਿਗੁਰੂ ਵਾਹਿਗੁਰੂ ਵਾਹਿਗੁਰੂ');
  assert.strictEqual(r.steps.length, 1);
  assert.strictEqual(r.steps[0][0], 'start');
  assert.ok(r.steps[0][1] >= 5000 && r.steps[0][1] <= 10000, String(r.steps[0][1]));
  assert.strictEqual(simranNow(s, r.t - 500), true);
  r = hear(s, r.t, 40, SINGING);
  assert.deepStrictEqual(
    r.steps.map((x) => x[0]),
    ['end'],
  );
  assert.strictEqual(simranNow(s, r.t - 500), false);
});

test('Simran heard imperfectly, with other words in between, still counts', () => {
  const s = createSimran();
  const said = [
    `ਸਤਿ ਨਾਮ ${W}`,
    `${twoWords[0]} ਕਰ ${lost(W, 'ਾ', 'ਗ', 'ੂ')}`,
    `${lost(W, 'ਗ', 'ੂ')} ਸਤਿ ਨਾਮ ${lost(W, 'ੂ')}`,
  ];
  const r = hear(s, 0, 30, (t) => said[Math.floor(t / 500) % 3]);
  assert.deepStrictEqual(
    r.steps.map((x) => x[0]),
    ['start'],
  );
});

test('the Fateh, a pangti with ਵਾਹਿਗੁਰੂ, or kirtan: never Simran', () => {
  const s = createSimran();
  let r = hear(s, 0, 60, SINGING);
  r = hear(s, r.t, 5, 'ਵਾਹਿਗੁਰੂ ਜੀ ਕਾ ਖਾਲਸਾ ਵਾਹਿਗੁਰੂ ਜੀ ਕੀ ਫਤਹਿ');
  r = hear(s, r.t, 30, SINGING_2);
  assert.strictEqual(r.steps.length, 0);
  assert.strictEqual(simranNow(s, r.t - 500), false);
});

test('a short Dhan Guru line inside the Simran does not end it', () => {
  const s = createSimran();
  let r = hear(s, 0, 20, 'ਵਾਹਿਗੁਰੂ ਵਾਹਿਗੁਰੂ');
  r = hear(s, r.t, 6, 'ਧਨ ਗੁਰੂ ਗੋਬਿੰਦ ਸਾਹਿਬ');
  r = hear(s, r.t, 10, 'ਵਾਹਿਗੁਰੂ ਵਾਹਿਗੁਰੂ');
  assert.ok(!r.steps.some((x) => x[0] === 'end'));
});

test('nothing heard yet: not Simran', () => {
  const s = createSimran();
  assert.strictEqual(simranNow(s, 1000), false);
  assert.strictEqual(simranStep(s, 1000), null);
});

test('"heard right now" (the lock gate) clears within seconds of the Simran stopping', () => {
  const s = createSimran();
  let r = hear(s, 0, 30, 'ਵਾਹਿਗੁਰੂ ਵਾਹਿਗੁਰੂ');
  assert.strictEqual(simranNow(s, r.t - 500), true);
  r = hear(s, r.t, 5, SINGING);
  assert.strictEqual(simranNow(s, r.t - 500), false);
});

test('two words join into one Waheguru only when the first is its first half', () => {
  assert.deepStrictEqual(countSimran(twoWords), { hits: 1, total: 1 });
  assert.deepStrictEqual(countSimran([lost(twoWords[0], 'ਾ'), twoWords[1]]), { hits: 1, total: 1 });
  // another word before ਗੁਰੂ is never a Waheguru, however close the two together are
  assert.deepStrictEqual(countSimran(['ਸਾਮਿ', 'ਗੁਰੂ']), { hits: 0, total: 2 });
});

test('the Fateh is recognised as heard, with ਖ਼ and ਫ਼ in either spelling', () => {
  const heard = lost(W, 'ੂ');
  assert.ok(fatehIn(`${heard} ਜੀ ਕਾ ਖਾਲਸਾ ${heard} ਜੀ ਕੀ ਫਤਿਹ`));
  // every word heard imperfectly: a letter or a vowel sign lost, ਜ heard as ਚ
  assert.ok(
    fatehIn(
      // satkar-ok: heard side (what the speech model may write), never a pangti
      [lost(W, 'ਾ', 'ੂ'), 'ਜੀ'.replace('ਜ', 'ਚ'), lost('ਕਾ', 'ਾ'), lost('ਖਾਲਸਾ', 'ਲ')].join(' '),
    ),
  );
  assert.ok(fatehIn('ਵਾਹਿਗੁਰੂ ਜੀ ਕਾ \u0A59ਾਲਸਾ'));
  assert.ok(fatehIn('ਵਾਹਿਗੁਰੂ ਜੀ ਕੀ \u0A5Eਤਿਹ'));
  assert.ok(!fatehIn('ਵਾਹਿਗੁਰੂ ਵਾਹਿਗੁਰੂ ਜੀਉ'));
  assert.ok(!fatehIn(SINGING));
});

test('Simran gone (slide comes down): only on seconds clearly heard without Waheguru', () => {
  const s = createSimran();
  let r = hear(s, 0, 30, 'ਵਾਹਿਗੁਰੂ ਵਾਹਿਗੁਰੂ');
  assert.strictEqual(simranGone(s, r.t), false);
  r = hear(s, r.t, 2, SINGING);
  assert.strictEqual(simranGone(s, r.t), false);
  r = hear(s, r.t, 3, SINGING);
  assert.strictEqual(simranGone(s, r.t), true);
  // a slow PC: only two transcripts in the last 6 s is too little to end it
  const slow = createSimran();
  for (let t = 0; t < 30000; t += 3000) noteHeard(slow, t, 'ਵਾਹਿਗੁਰੂ ਵਾਹਿਗੁਰੂ');
  noteHeard(slow, 33000, SINGING);
  assert.strictEqual(simranGone(slow, 33000), false);
});

test('Simran after kirtan: start within about 10 s (a short sung Simran shows the slide)', () => {
  const s = createSimran();
  let r = hear(s, 0, 60, SINGING);
  const t0 = r.t;
  r = hear(s, r.t, 22, 'ਵਾਹਿਗੁਰੂ ਵਾਹਿਗੁਰੂ');
  assert.strictEqual(r.steps.length, 1);
  const after = r.steps[0][1] - t0;
  assert.ok(after >= 8000 && after <= 11000, String(after));
  // a slow PC (a transcript every 2 s) still starts it
  const slow = createSimran();
  let steps = [];
  for (let t = 0; t < 30000; t += 2000) {
    noteHeard(slow, t, 'ਵਾਹਿਗੁਰੂ ਵਾਹਿਗੁਰੂ');
    const st = simranStep(slow, t);
    if (st) steps = steps.concat(st);
  }
  assert.deepStrictEqual(steps, ['start']);
});

test('a few Waheguru words before a pause: never the slide over the Shabad (rn03, 148 s)', () => {
  const s = createSimran();
  let r = hear(s, 0, 30, SINGING);
  r = hear(s, r.t, 6, `${W} ${SINGING}`); // a short burst inside the kirtan
  // then a pause: only a transcript now and then, none with a Waheguru
  let { t } = r;
  const up = [500, 2500, 1000, 500, 1100, 4500, 500, 500].some((gap) => {
    t += gap;
    noteHeard(s, t, 'ਨਾ');
    simranStep(s, t);
    return s.on && simranHeard(s, t);
  });
  assert.strictEqual(up, false);
  // real Simran: heard, on a slow PC too (two transcripts in the last 6 s)
  const slow = createSimran();
  let heard = false;
  for (let t2 = 0; t2 < 30000; t2 += 2000) {
    noteHeard(slow, t2, `${W} ${W}`);
    if (simranStep(slow, t2) === 'start') heard = simranHeard(slow, t2);
  }
  assert.strictEqual(heard, true);
});

test('a pangti that is mostly Waheguru (the Bhatt Swaiye refrain) says nothing during Simran', () => {
  assert.strictEqual(waheguruLine(`${W} ${W} ${W} ${twoWords[0]} ਜੀਉ`), true);
  assert.strictEqual(waheguruLine(`${W} ${W}`), true);
  assert.strictEqual(waheguruLine(SINGING), false);
  assert.strictEqual(waheguruLine(`${W} ${SINGING}`), false);
  assert.strictEqual(waheguruLine(''), false);
});

// A Jaikara or the Fateh: the screen stays on its pangti (CALL_HOLD in VoiceFollow.jsx).
const JAIKARA = 'ਬੋਲੇ ਸੋ ਨਿਹਾਲ';
const ANSWER = 'ਸਤਿ ਸ੍ਰੀ ਅਕਾਲ';
const FATEH = `${W} ਜੀ ਕਾ ਖ਼ਾਲਸਾ ${W} ਜੀ ਕੀ ਫ਼ਤਿਹ`;

test('a Jaikara and the Fateh are calls, whole or in part', () => {
  [
    JAIKARA,
    ANSWER,
    FATEH,
    `${W} ਜੀ ਕਾ`, // only the beginning heard so far
    'ਜੀ ਕਾ ਖਾਲਸਾ', // only the end left in the transcript
    'ਜੀ ਕੀ ਫਤਹ',
    JAIKARA.replace(/ /g, ''), // words run together by the speech model
  ].forEach((t) => assert.ok(callIn(t), t));
});

test('one word of a call is not a call: those words are in many pangtis', () => {
  ['ਨਿਹਾਲ', 'ਅਕਾਲ', 'ਬੋਲੇ', 'ਸੋ ਨਿਹਾਲ', 'ਸ੍ਰੀ ਅਕਾਲ', W, `${W} ${W} ${W}`, SINGING].forEach((t) =>
    assert.ok(!callIn(t), t),
  );
  assert.ok(callIn('ਸੋ ਨਿਹਾਲ', true)); // right after the rest of the Jaikara
});

test('a Jaikara heard in pieces, with its pauses, is one call', () => {
  const s = createSimran();
  noteHeard(s, 1000, 'ਬੋਲੇ');
  assert.ok(!callNow(s, 1000));
  noteHeard(s, 4000, 'ਸੋ ਨਿਹਾਲ');
  assert.ok(callNow(s, 4000));
  noteHeard(s, 8000, 'ਸ੍ਰੀ ਅਕਾਲ');
  assert.ok(callNow(s, 13000));
  assert.ok(!callNow(s, 13500));
});

test('what was heard beside the call is kept, the call is left out', () => {
  assert.strictEqual(besideCall(`${ANSWER} ${SINGING}`).trim(), SINGING);
  assert.strictEqual(besideCall(SINGING), SINGING);
});

test('the Fateh said over and over is not Simran', () => {
  const s = createSimran();
  assert.strictEqual(hear(s, 0, 20, FATEH).steps.length, 0);
});

test('a pangti with the Fateh is known only as written', () => {
  assert.ok(fatehLine(`${W} ਜੀ ਕੀ ਫਤਹ ॥`));
  assert.ok(!fatehLine(`${W} ${W}`));
  assert.ok(!fatehLine(`${lost(W, 'ੂ')} ਜੀ ਕੀ`));
});

test('a pangti with Waheguru in it, as written; and what is heard being mostly Waheguru', () => {
  assert.strictEqual(hasWaheguru(`${W} ${W} ॥`), true);
  assert.strictEqual(hasWaheguru(`ਅੱਜ ${W} ਜੀ`), true);
  assert.strictEqual(hasWaheguru(twoWords.join(' ')), true);
  assert.strictEqual(hasWaheguru(lost(W, 'ਿ')), false); // every lagan matra is compared
  assert.strictEqual(hasWaheguru(SINGING), false);
  assert.strictEqual(hasWaheguru(''), false);
  assert.strictEqual(mostlyWaheguru(`${W} ${W} ਜੀ`), true);
  assert.strictEqual(mostlyWaheguru(`${lost(W, 'ਿ')} ਜੀ`), true); // heard words: a sign lost is fine
  assert.strictEqual(mostlyWaheguru(`${W} ${SINGING}`), false);
  assert.strictEqual(mostlyWaheguru(''), false);
});

test('about how many Waheguru in a row; a pangti in between starts the count again', () => {
  const s = createSimran();
  let r = hear(s, 0, 3, `${W} ${W} ${W} ${W}`); // about one a second (4 s heard at a time)
  assert.ok(s.row >= 4 && s.row < 7.5, `${s.row}`);
  r = hear(s, r.t, 5, `${W} ${W} ${W} ${W}`);
  assert.ok(s.row >= 7, `${s.row}`);
  hear(s, r.t, 0.5, 'ਜੀ'); // one word lost between two Waheguru: still the same row
  r = hear(s, r.t + 500, 0.5, `${W} ${W} ${W} ${W}`);
  assert.ok(s.row >= 7, `${s.row}`);
  assert.strictEqual(s.rowNow, true);
  r = hear(s, r.t, 1, `${SINGING} ${W}`);
  assert.strictEqual(s.row, 0);
  assert.strictEqual(s.rowNow, false); // the pangti is back: no slide now
  // Two or three Waheguru after a pangti, as in a refrain, never come near seven.
  r = hear(s, r.t, 2, `${W} ${W}`);
  assert.ok(s.row < 5, `${s.row}`);
  hear(s, r.t + 5000, 0.5, `${W} ${W}`); // after a silence: not the same row
  assert.strictEqual(s.row, 2);
});

test('a Shabad the sevadaar picks during Simran is not covered before that Simran is over', () => {
  const s = createSimran();
  assert.strictEqual(skipAtLock(s, 20000, false, true), false); // no Simran: nothing to wait for
  let r = hear(s, 20000, 3, `${W} ${W} ${W} ${W} ${W} ${W} ${W}`);
  assert.ok(s.row >= 7 && !s.on); // the slide can be up before s.on
  assert.strictEqual(skipAtLock(s, r.t, false, true), true); // picked by hand
  assert.strictEqual(skipAtLock(s, r.t, true, false), true); // taken down before Autopilot's own lock
  assert.strictEqual(skipAtLock(s, r.t, false, false), false);
  assert.strictEqual(simranOver(s, r.t), false);
  r = hear(s, r.t, 12, SINGING); // Simran stopped before s.on: it is over all the same
  assert.strictEqual(simranOver(s, r.t), true);
  assert.strictEqual(skipAtLock(s, r.t, true, false), false);
  r = hear(s, r.t, 30, `${W} ${W} ${W} ${W}`);
  assert.ok(s.on);
  assert.strictEqual(skipAtLock(s, r.t, false, false), 'lock');
  assert.strictEqual(skipAtLock(s, r.t, 'lock', true), true);
  assert.strictEqual(simranOver(s, r.t + 60000), false); // s.on: simranStep says when it ends
});
