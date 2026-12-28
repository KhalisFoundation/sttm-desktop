// Following by the sound itself: the shared model pass, the pangti (sound-tracker, follower), and
// the Shabad (shabad-judge, shabad-finder). With a pretend speech model: the sound says which
// letter each frame holds. Everyday words only (days, months, colours), never Gurbani.
const { describe, it } = require('node:test');
const assert = require('node:assert');
const { MODEL } = require('./infer');
const pace = require('./pace');
const { SharedSound, soundOf, FRAME } = require('./shared-sound');
const { buildPaths, rahaoPangtis } = require('./pangti-paths');
const { SoundTracker } = require('./sound-tracker');
const { ShabadJudge } = require('./shabad-judge');
const { ShabadFinder } = require('./shabad-finder');
const { Follower } = require('./follower');
const { Recognizer } = require('./recognizer');

const DAYS = 'ਸੋਮਵਾਰ ਮੰਗਲਵਾਰ ਬੁੱਧਵਾਰ';
const MONTHS = 'ਜਨਵਰੀ ਫਰਵਰੀ ਅਪ੍ਰੈਲ ਅਗਸਤ';
const COLOURS = 'ਲਾਲ ਪੀਲਾ ਨੀਲਾ ਚਿੱਟਾ';
const FRUIT = 'ਅੰਬ ਕੇਲਾ ਸੇਬ ਅਨਾਰ';
const OTHER = 'ਕੁਰਸੀ ਮੇਜ਼ ਕਿਤਾਬ ਘੜੀ'; // in no Shabad
const SIMRAN = 'ਵਾਹਿਗੁਰੂ';
const HEADING = 'ਮਹਲਾ';

const RATE = 16000;
const CHUNK = 4096;
const vocab = [
  '<blank>',
  '▁',
  ...new Set([DAYS, MONTHS, COLOURS, FRUIT, OTHER, SIMRAN, HEADING].join('').replace(/ /g, '')),
];
const blank = 0;
Object.assign(MODEL, { vocab, blank });
const words = (text) => text.split(' ');
// The letters of the texts one after the other: each heard for one frame, two blanks after it.
const lettersOf = (texts) =>
  texts
    .flatMap(words)
    .flatMap((w) => ['▁', ...w])
    .flatMap((ch) => [vocab.indexOf(ch), blank, blank]);
const scoresOf = (ids, sure = 0.9) => {
  const C = vocab.length;
  const data = new Float32Array(ids.length * C).fill(Math.log((1 - sure) / (C - 1)));
  ids.forEach((id, t) => {
    data[t * C + id] = Math.log(sure);
  });
  return { data, frames: ids.length, C };
};
const say = (...texts) => scoresOf(lettersOf(texts));
// The same as sound: the value of a frame's samples is its letter.
const soundOfTexts = (...texts) => {
  const ids = lettersOf(texts);
  const pcm = new Float32Array(ids.length * FRAME);
  ids.forEach((id, t) => pcm.fill(id / 1000, t * FRAME, (t + 1) * FRAME));
  return pcm;
};
const pretendModel = (sure = 0.95) => {
  const infer = {
    passes: 0,
    hear() {},
    greedy: ({ data, frames, C }) => {
      const ids = [];
      for (let t = 0; t < frames; t += 1) {
        const frame = data.subarray(t * C, (t + 1) * C);
        ids.push(frame.indexOf(Math.max(...frame)));
      }
      return ids.filter((id, i) => id !== blank && id !== ids[i - 1]);
    },
    decode: (ids) =>
      ids
        .map((id) => vocab[id])
        .join('')
        .replace(/▁/g, ' ')
        .trim(),
    confidence: () => 0.9,
  };
  infer.emissions = async (buf) => {
    infer.passes += 1;
    const ids = Array.from({ length: Math.floor(buf.length / FRAME) }, (_, t) =>
      Math.round(buf[t * FRAME] * 1000),
    );
    return scoresOf(ids, sure);
  };
  return infer;
};
// As a streaming model: it is told of each chunk as it comes, and answers only for a window that ends
// with the newest one. The last frames are not known yet.
const pretendStream = () => {
  const infer = pretendModel();
  const { emissions } = infer;
  return Object.assign(infer, {
    stream: {},
    chunks: [],
    hear: (_, sound) => infer.chunks.push(sound),
    emissions: async (buf) => {
      const newest = infer.chunks[infer.chunks.length - 1];
      assert.deepStrictEqual(buf.slice(-newest.length), newest);
      const { data, frames, C } = await emissions(buf);
      return { data: data.slice(0, (frames - 3) * C), frames: frames - 3, C };
    },
  });
};
// Calls `hear(chunk, seconds played)` with the sound piece by piece until it returns something.
const play = async (pcm, hear, size = CHUNK) => {
  for (let i = 0; i + size <= pcm.length; i += size) {
    // eslint-disable-next-line no-await-in-loop
    const out = await hear(pcm.slice(i, i + size), (i + size) / RATE);
    if (out) return out;
  }
  return null;
};

describe('letters with a nukta', () => {
  it('stay on the path when the model writes them as letter + nukta', () => {
    const modelLetters = ['<blk>', '\u2581', ...'\u0a32\u0a38\u0a16\u0a17\u0a1c\u0a2b\u0a3c'];
    const ids = new Map(modelLetters.map((ch, i) => [ch, i]));
    [...'\u0a33\u0a36\u0a59\u0a5a\u0a5b\u0a5e'].forEach((letter, i) => {
      const steps = [...buildPaths([[letter]], ids, 0).letter].filter((id) => id !== 0);
      // the word's space, the letter, its nukta
      assert.deepStrictEqual(steps, [1, 2 + i, ids.get('\u0a3c')]);
    });
  });
});

describe('the shared sound', () => {
  const second = () => new Float32Array(RATE);

  it('two listeners on one beat share one pass', async () => {
    const infer = pretendModel();
    const sound = new SharedSound(infer);
    sound.push(second(), RATE);
    sound.push(second(), RATE);
    const [a, b] = await Promise.all([sound.pass(), sound.pass()]);
    assert.strictEqual(a, b);
    assert.strictEqual(infer.passes, 1);
  });

  it('a chunk offered by every listener is kept once', () => {
    const sound = new SharedSound(pretendModel());
    const chunk = second();
    sound.push(chunk, RATE);
    sound.push(chunk, RATE);
    assert.strictEqual(sound.n, RATE);
  });

  it('under a second of sound there is nothing to read', async () => {
    const sound = new SharedSound(pretendModel());
    sound.push(new Float32Array(RATE / 2), RATE);
    assert.strictEqual(await sound.pass(), null);
  });

  it('frames of neighbouring windows line up', async () => {
    const sound = new SharedSound(pretendModel());
    const starts = [];
    for (let i = 0; i < 14; i += 1) {
      sound.push(second(), RATE);
      // eslint-disable-next-line no-await-in-loop
      starts.push((await sound.pass())?.frame0 ?? 0);
    }
    assert.ok(starts.every(Number.isInteger));
    assert.ok(starts[starts.length - 1] > 0); // the first sound has left the 10 s window
  });

  it('every second beat while a Shabad is followed, every beat while one is searched', () => {
    const beats = (following) => {
      const sound = new SharedSound(pretendModel());
      const seen = new Set();
      for (let i = 0; i < 64; i += 1) {
        sound.push(new Float32Array(2048), RATE); // a quarter of a beat
        if (following) sound.followedAt = sound.n;
        seen.add(sound.beat);
      }
      return seen.size;
    };
    assert.strictEqual(beats(false), 17);
    assert.strictEqual(beats(true), 9);
  });

  it('on a slow computer the beats are as far apart as its pace asks', () => {
    const own = pace.hopS;
    const sound = new SharedSound(pretendModel());
    const seen = new Set();
    try {
      pace.hopS = () => 1.5;
      for (let i = 0; i < 64; i += 1) {
        sound.push(new Float32Array(2048), RATE); // a quarter of a beat
        seen.add(sound.beatNow(true));
      }
    } finally {
      pace.hopS = own;
    }
    assert.deepStrictEqual([...seen], [0, 3, 6, 9, 12, 15]);
  });

  it('one shared sound for each loaded model', () => {
    const infer = pretendModel();
    assert.strictEqual(soundOf(infer), soundOf(infer));
    assert.notStrictEqual(soundOf(infer), soundOf(pretendModel()));
  });
});

describe('the pangti being sung', () => {
  const make = (...pangtis) => new SoundTracker(pangtis.map(words), MODEL);
  // The pangti shown after each text.
  const hearAll = (tracker, texts) =>
    texts.map((text) => {
      const scores = say(text);
      return tracker.hear(scores, 0, scores.frames);
    });

  it('it follows the pangtis as they are sung, and one sung again', () => {
    const t = make(DAYS, MONTHS, COLOURS);
    assert.deepStrictEqual(hearAll(t, [DAYS, MONTHS, MONTHS, COLOURS]), [0, 1, 1, 2]);
  });

  it('it finds a pangti from the middle of the Shabad', () => {
    assert.deepStrictEqual(hearAll(make(DAYS, MONTHS, COLOURS), [COLOURS]), [2]);
  });

  it('words of no pangti hold the pangti on screen', () => {
    const t = make(DAYS, MONTHS, COLOURS);
    assert.deepStrictEqual(hearAll(t, [MONTHS, 'ਮੇਜ਼ ਕਿਤਾਬ', 'ਘੜੀ', COLOURS]), [1, 1, 1, 2]);
  });

  it('simran holds it however long it is sung', () => {
    const simran = new Array(12).fill(`${SIMRAN} ${SIMRAN}`);
    const shown = hearAll(make(DAYS, MONTHS, COLOURS), [MONTHS, ...simran, MONTHS]);
    assert.deepStrictEqual(shown, new Array(14).fill(1));
  });

  it('one matra tells two pangtis apart', () => {
    const [aa, ii] = ['ਪੀਲਾ ਨੀਲਾ', 'ਪੀਲੀ ਨੀਲੀ'];
    assert.strictEqual(hearAll(make(aa, ii), [ii, ii]).pop(), 1);
    assert.strictEqual(hearAll(make(aa, ii), [aa, aa]).pop(), 0);
  });

  it('the newest frames count for now only: they are scored again with the next window', () => {
    const t = make(DAYS, MONTHS, COLOURS);
    hearAll(t, [DAYS]);
    const before = JSON.stringify([...t.at, ...t.held]);
    assert.strictEqual(t.hear(say(MONTHS), 0, 0), 1);
    assert.strictEqual(JSON.stringify([...t.at, ...t.held]), before);
  });

  it('the sevadaar moves the screen: it carries on from there', () => {
    const t = make(DAYS, MONTHS, COLOURS, FRUIT);
    hearAll(t, [DAYS]);
    t.seek(2);
    assert.strictEqual(t.cur, 2);
    assert.deepStrictEqual(hearAll(t, [COLOURS, FRUIT]), [2, 3]);
  });

  it('a model with its blank after the last letter works the same', () => {
    const letters = vocab.slice(1);
    const last = letters.length;
    const t = new SoundTracker([DAYS, MONTHS].map(words), { vocab: letters, blank: last });
    const scores = scoresOf(lettersOf([MONTHS]).map((id) => (id === blank ? last : id - 1)));
    assert.strictEqual(t.hear(scores, 0, scores.frames), 1);
  });

  it('a model that writes several letters at once is refused, not followed badly', () => {
    const pieces = { vocab: ['<unk>', '▁', 'ਸੋਮ'], blank: 0 };
    assert.throws(() => new SoundTracker([words(DAYS)], pieces), /more than one letter/);
  });

  it('the word being sung', () => {
    const t = make(DAYS, MONTHS);
    hearAll(t, ['ਸੋਮਵਾਰ ਮੰਗਲਵਾਰ']);
    assert.strictEqual(t.word, 1);
  });

  it('numbers and dandas are passed over, a pangti is never changed', () => {
    const pangti = Object.freeze(words(`${DAYS} ॥੧॥`));
    const t = new SoundTracker([pangti, words(MONTHS)], MODEL);
    assert.deepStrictEqual(hearAll(t, [DAYS, MONTHS]), [0, 1]);
  });

  it('the rahao: the marked pangti and those before it, back to the end of a stanza', () => {
    const lines = [`${DAYS} ॥੧॥`, FRUIT, `${COLOURS} ॥੧॥ ਰਹਾਉ ॥`, MONTHS];
    assert.deepStrictEqual(rahaoPangtis(lines.map(words)), [false, true, true, false]);
  });

  it('it knows when another pangti is close', () => {
    const t = make(DAYS, MONTHS, COLOURS);
    hearAll(t, [DAYS]);
    assert.ok(t.lead > 6);
    hearAll(t, ['ਜਨ']); // the first letters of the next one
    assert.ok(t.lead < 6);
    hearAll(t, ['ਵਰੀ ਫਰਵਰੀ']);
    assert.strictEqual(t.cur, 1);
    assert.ok(t.lead > 6);
  });
});

describe('the follower and the recognizer on one model', () => {
  const lines = [DAYS, MONTHS, COLOURS].map((text, i) => ({
    verseId: 100 + i,
    words: words(text),
  }));
  const opts = { inputSr: RATE };

  it('it says which pangti and which word is being sung', async () => {
    const f = new Follower(pretendModel(), null, lines, opts);
    const shown = [];
    await play(soundOfTexts(DAYS, MONTHS, COLOURS), async (pcm) => {
      const out = await f.push(pcm);
      if (out) shown.push(out);
    });
    assert.deepStrictEqual([...new Set(shown.map((s) => s.verseId))], [100, 101, 102]);
    assert.strictEqual(shown[0].confidence, 1);
    const last = shown.pop();
    assert.strictEqual(last.lineIndex, 2);
    assert.strictEqual(last.wordIndex, 2);
    assert.strictEqual(f.cur, 2);
  });

  it('a new session does not begin with the sound of the one before', async () => {
    const infer = pretendModel();
    const hear = async (f, ...texts) => {
      let last = null;
      await play(soundOfTexts(...texts), async (pcm) => {
        last = (await f.push(pcm)) || last;
      });
      return last;
    };
    await hear(new Follower(infer, null, lines, opts), COLOURS, COLOURS);
    const f = new Follower(infer, null, lines, { ...opts, newSession: true });
    assert.strictEqual(f.buf.length, 0);
    assert.strictEqual((await hear(f, DAYS)).lineIndex, 0);
  });

  it('after the sevadaar moved the screen, the sound from before no longer counts', async () => {
    const f = new Follower(pretendModel(), null, lines, opts);
    const all = soundOfTexts(DAYS, COLOURS);
    const change = soundOfTexts(DAYS).length;
    const shown = [];
    let at = 0;
    await play(all, async (pcm) => {
      at += pcm.length;
      if (at > change && !shown.length) f.seek(2);
      const out = await f.push(pcm);
      if (at > change && out) shown.push(out.lineIndex);
    });
    assert.deepStrictEqual([...new Set(shown)], [2]);
  });

  it('it hands its last seconds of sound to the follower that takes over', async () => {
    const f = new Follower(pretendModel(), null, lines, opts);
    assert.strictEqual(f.buf.length, 0);
    const pcm = soundOfTexts(DAYS, MONTHS);
    await play(pcm, async (chunk) => {
      await f.push(chunk);
    });
    const end = Math.floor(pcm.length / CHUNK) * CHUNK;
    assert.deepStrictEqual(f.buf, pcm.slice(end - 4 * RATE, end));
  });

  it('while a Shabad is followed, its text comes from the pass the follower needs anyway', async () => {
    const passes = async (withText) => {
      const infer = pretendModel();
      const f = new Follower(infer, null, lines, opts);
      const r = new Recognizer(infer, { ...opts, windowS: 4, hopS: 0.5 });
      const texts = [];
      await play(soundOfTexts(DAYS, MONTHS, COLOURS), async (pcm) => {
        const out = withText && (await r.push(pcm));
        if (out) texts.push(out.text);
        await f.push(pcm);
      });
      assert.strictEqual(texts.join().includes(MONTHS), withText);
      return infer.passes;
    };
    assert.strictEqual(await passes(true), await passes(false));
  });

  it('a streaming model hears each chunk once, and is asked for windows that end with one', async () => {
    const infer = pretendStream();
    const f = new Follower(infer, null, lines, opts);
    const r = new Recognizer(infer, { ...opts, windowS: 4, hopS: 0.5 });
    const shown = new Set();
    const texts = [];
    let chunks = 0;
    const hear = async (pcm) => {
      chunks += 1;
      const text = await r.push(pcm);
      const line = await f.push(pcm);
      if (text) texts.push(text.text);
      if (line) shown.add(line.verseId);
    };
    await play(soundOfTexts(DAYS, MONTHS, COLOURS), hear, 3000); // no chunk ends on a beat
    assert.deepStrictEqual([...shown], [100, 101, 102]);
    assert.ok(texts.join().includes(MONTHS));
    assert.strictEqual(infer.chunks.length, chunks);
  });

  it('when a Bani takes over from a Shabad, a streaming model still reads the text on the beat', async () => {
    const infer = pretendStream();
    const f = new Follower(infer, null, lines, opts);
    const r = new Recognizer(infer, { ...opts, windowS: 4, hopS: 0.5 });
    const { emissions } = infer;
    const asked = [];
    infer.emissions = (buf) => {
      asked.push(infer.chunks.length);
      return emissions(buf);
    };
    const hear = async (pcm, at) => {
      await r.push(pcm);
      if (at < 3) await f.push(pcm); // then the Bani's own follower takes over
    };
    await play(new Float32Array(8 * RATE), hear, 2048); // a quarter of a beat
    assert.deepStrictEqual(
      asked.filter((n) => n > 47),
      [48, 52, 56, 60],
    );
  });

  it('it keeps the letter scores its text was read from, for the check before a Bani opens', async () => {
    const infer = pretendModel();
    const r = new Recognizer(infer, { ...opts, windowS: 10, hopS: 0.5 });
    assert.strictEqual(r.scores, null);
    const heard = await play(soundOfTexts(DAYS), (pcm) => r.push(pcm));
    assert.strictEqual(infer.decode(infer.greedy(r.scores)), heard.text);
    assert.strictEqual(infer.passes, 1); // the check needs no pass of its own
  });
});

describe('how well a Shabad explains the sound', () => {
  const judge = new ShabadJudge(MODEL);
  const ONE = judge.song([DAYS, MONTHS].map(words));
  const TWO = judge.song([COLOURS, FRUIT].map(words));
  // How much better `song` explains what is said than "nothing is sung", as the finder asks it.
  const gain = (song, ...texts) => {
    const heard = judge.hear(say(...texts));
    const none = judge.none(heard, 0);
    return judge.explain(song, heard, 0, { before: none.peaks, once: true }).score - none.score;
  };

  it('the Shabad being sung explains it better than another one', () => {
    assert.ok(gain(ONE, DAYS) > 10);
    assert.ok(gain(TWO, DAYS) < 1);
    assert.ok(gain(TWO, COLOURS) > 10);
  });

  it('it tells the pangti sung last', () => {
    assert.strictEqual(judge.explain(ONE, judge.hear(say(DAYS)), 0).line, 0);
    assert.strictEqual(judge.explain(ONE, judge.hear(say(DAYS, MONTHS)), 0).line, 1);
  });

  it('words of no Shabad count against each of them', () => {
    assert.ok(gain(ONE, OTHER) < 1);
    assert.ok(gain(TWO, OTHER) < 1);
  });

  it('one word sung again and again is no more proof than once', () => {
    const [word] = words(DAYS);
    assert.ok(gain(ONE, word, word, word, word) < gain(ONE, word) + 3);
    assert.ok(gain(ONE, DAYS) > gain(ONE, word, word, word, word) + 5);
  });

  it('simran belongs to no Shabad and counts against none', () => {
    const score = (...texts) => judge.explain(ONE, judge.hear(say(...texts)), 0).score;
    const simran = new Array(6).fill(SIMRAN);
    assert.ok(score(DAYS, ...simran) > score(DAYS) - 4);
    assert.ok(score(DAYS, OTHER, OTHER) < score(DAYS) - 20);
    assert.ok(judge.none(judge.hear(say(...simran)), 0).score > -4);
    assert.ok(gain(ONE, ...simran) < 1);
  });

  it('a heading is not sung, and the pangtis keep their place in the Shabad', () => {
    const song = judge.song([HEADING, DAYS, MONTHS].map(words));
    assert.deepStrictEqual(song.of, [1, 2]);
    assert.strictEqual(judge.explain(song, judge.hear(say(MONTHS)), 0).line, 2);
  });

  it('it hears where one Shabad gave way to the other', () => {
    const heard = judge.hear(say(DAYS, MONTHS, COLOURS));
    const now = judge.explain(ONE, heard, 0);
    const next = judge.explain(TWO, heard, 0, { before: now.peaks, once: true });
    assert.ok(next.score > now.score + 10);
    assert.ok(Math.abs(next.since - say(DAYS, MONTHS).frames) <= 6);
  });
});

describe('the Shabad being sung', () => {
  const ONE = 1;
  const TWO = 2;
  const COPY = 3; // the second one, stored again
  const BOOK = {
    [ONE]: [DAYS, MONTHS],
    [TWO]: [COLOURS, FRUIT],
    [COPY]: [COLOURS, FRUIT],
  };
  const versesOf = (id) => BOOK[id].map((l, i) => ({ verseId: id * 10 + i, words: words(l) }));
  // `named`: the Shabads the text search comes up with.
  const make = ({ sure, named = [ONE, TWO] } = {}) => {
    const infer = pretendModel(sure);
    const finder = new ShabadFinder(infer, {
      search: async () => named.map((shabadId) => ({ shabadId })),
      load: async (id) => ({ verses: versesOf(id) }),
      same: (a, b) => a !== b && [a, b].sort().join() === [TWO, COPY].join(),
    });
    return { infer, finder, sound: soundOf(infer) };
  };
  // What is found first: { shabadId, verseId, at: seconds }, or null. `screen`: what the projector
  // shows.
  const find = ({ finder, sound }, texts, screen) =>
    play(soundOfTexts(...texts), async (pcm, at) => {
      sound.push(pcm, RATE);
      const found = await finder.look(screen);
      return found && { ...found, at };
    });
  const secondsOf = (texts) => soundOfTexts(...texts).length / RATE;

  it('nothing on screen: it names the Shabad being sung and its pangti', async () => {
    const found = await find(make(), BOOK[TWO], null);
    assert.strictEqual(found.shabadId, TWO);
    assert.strictEqual(found.verseId, TWO * 10);
    assert.ok(found.at < 5);
  });

  it('words of no Shabad name nothing', async () => {
    assert.strictEqual(await find(make(), [OTHER, OTHER, OTHER], null), null);
  });

  it('the Shabad on screen is the one sung: it stays', async () => {
    assert.strictEqual(await find(make(), [...BOOK[ONE], ...BOOK[ONE]], ONE), null);
  });

  it('another Shabad begins: it says so, later when the one on screen has been there for long', async () => {
    const wait = async (before) => {
      const found = await find(make(), [...before, ...BOOK[TWO], ...BOOK[TWO]], ONE);
      assert.strictEqual(found.shabadId, TWO);
      return found.at - secondsOf(before);
    };
    const long = new Array(6).fill(BOOK[ONE]).flat(); // over 30 s
    assert.ok((await wait(long)) > (await wait(BOOK[ONE])));
  });

  it('a Shabad on screen that was never heard has not proved itself, however long it is there', async () => {
    const wait = async (before) => {
      const found = await find(make(), [...before, ...BOOK[TWO], ...BOOK[TWO]], ONE);
      return found.at - secondsOf(before);
    };
    const heard = new Array(6).fill(BOOK[ONE]).flat(); // over 30 s
    const notHeard = [new Array(60).fill(SIMRAN).join(' ')]; // the same
    assert.ok(secondsOf(notHeard) > 30);
    assert.ok((await wait(notHeard)) < (await wait(heard)));
  });

  it('unclear sound is left to the other rules', async () => {
    assert.strictEqual(await find(make({ sure: 0.7 }), BOOK[TWO], null), null);
  });

  it('a copy of the same text is neither a rival nor another Shabad', async () => {
    const named = [TWO, COPY];
    assert.ok(named.includes((await find(make({ named }), BOOK[TWO], null)).shabadId));
    assert.strictEqual(await find(make({ named }), BOOK[TWO], COPY), null);
  });

  it('a Bani, a reading, the simran slide: left alone, at no cost', async () => {
    const finder = make();
    assert.strictEqual(await find(finder, BOOK[TWO], 'bani:9'), null);
    assert.strictEqual(await find(finder, BOOK[TWO], 'other'), null);
    assert.strictEqual(finder.infer.passes, 0);
  });
});
