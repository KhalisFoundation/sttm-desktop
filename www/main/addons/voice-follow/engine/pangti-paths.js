// How a pangti is matched with the sound. A pangti is a path through the speech model's letter
// scores, one frame (40 ms) after the other. sound-tracker.js walks these paths to know which
// pangti is sung, shabad-judge.js to know which Shabad.
//
// A pangti is used exactly as given: every letter and matra is a step on its path. Leniency is on
// the heard side only (`floor`, `other`): how much a wrongly heard letter may count, never which
// letters a pangti has.

const COSTS = {
  // What was heard
  floor: 4, // the most one frame counts against a path: a misheard letter must not rule it out
  spaceFloor: 1, // the same for a word space, which the model often leaves out
  again: 1, // the same letter heard once more (a long held vowel)
  noSpace: 0.3, // a word started without its space being heard
  // Singing that is in no pangti (alaap, talk): a pangti is held meanwhile
  other: 2, // each letter heard then
  enterOther: 1.5,
  leaveOther: 0.5,
  enterPhrase: 1, // simran and the like are known: singing them costs nothing more
  // Moving between pangtis
  same: 0.7,
  next: 1.2,
  prev: 2.5,
  skip: 3, // over one pangti
  rahao: 2, // to a pangti of the rahao, from anywhere
  far: 6, // to any other pangti
  leaveEarly: 2, // leaving a pangti before its last word
  enterLate: 4, // entering a pangti after its first word
  // Believing it
  proof: 6, // a pangti just entered counts this much less...
  proofLetters: 4, // ...until this many of its letters were heard
};

const NEVER = -1e9;
const SPACE = '▁';
const NUMBER = /^[੦-੯0-9॥।]+$/;
const HEADING = /ਮਹਲਾ|ੴ|ਘਰੁ|^ਪਉੜੀ|^ਸਲੋਕ|^ਰਾਗੁ|ਮਃ/;

// Every path carries a tag: the letters heard since its pangti was entered, plus TAG * the frame
// its Shabad began.
const TAG = 256;
const MOST_LETTERS = TAG - 6;
const lettersOf = (tag) => tag % TAG;

// The model's letters. A model that writes several letters at once cannot be followed this way: say
// so, or it would only seem to hear badly.
function letterIds(vocab) {
  const long = vocab.find((piece) => !/^<.*>$/.test(piece) && [...piece].length > 1);
  if (long) throw new Error(`this speech model writes more than one letter at a time ("${long}")`);
  return new Map(vocab.map((ch, i) => [ch, i]));
}

// The place of the largest value.
function topOf(values) {
  let top = 0;
  for (let i = 1; i < values.length; i += 1) if (values[i] > values[top]) top = i;
  return top;
}

// What each letter costs in one frame of letter scores (logarithms), against the best one: written
// to `cost`. Returns the letter heard.
function price(scores, cost, space) {
  const heard = topOf(scores);
  for (let k = 0; k < scores.length; k += 1) {
    // eslint-disable-next-line no-param-reassign
    cost[k] = Math.max(scores[k] - scores[heard], k === space ? -COSTS.spaceFloor : -COSTS.floor);
  }
  return heard;
}

// Which pangtis are the rahao: the one marked ਰਹਾਉ, and those before it back to the end of a stanza
// or a heading.
function rahaoPangtis(pangtis) {
  const marked = (words) => words.includes('ਰਹਾਉ');
  const closes = (words) =>
    NUMBER.test(words[words.length - 1] || '') || marked(words) || HEADING.test(words.join(' '));
  const rahao = new Array(pangtis.length).fill(false);
  pangtis.forEach((words, i) => {
    if (!marked(words)) return;
    let first = i;
    while (first > 0 && !closes(pangtis[first - 1])) first -= 1;
    rahao.fill(true, first, i + 1);
  });
  return rahao;
}

// BaniDB writes these letters as one character; the speech model writes the letter, then its nukta.
// Both are steps on the path, so no letter of a pangti is passed over (as in follower2.js).
const NUKTA = '\u0a3c';
const WITH_NUKTA = new Map([
  ['\u0a33', '\u0a32'],
  ['\u0a36', '\u0a38'],
  ['\u0a59', '\u0a16'],
  ['\u0a5a', '\u0a17'],
  ['\u0a5b', '\u0a1c'],
  ['\u0a5e', '\u0a2b'],
]);
const stepsOf = (ch, ids) =>
  !ids.has(ch) && WITH_NUKTA.has(ch)
    ? [ids.get(WITH_NUKTA.get(ch)), ids.get(NUKTA)]
    : [ids.get(ch)];

// The paths of all pangtis, one after the other: a blank, then each letter followed by a blank.
// Only numbers and dandas are passed over, as in compared.js.
// Words from the number mark on (such as ਰਹਾਉ) stay on the path but need not be sung.
function buildPaths(pangtis, ids, blank) {
  const space = ids.get(SPACE);
  const letter = [];
  const wordStart = [];
  const wordEnd = [];
  const direct = []; // straight from the letter before, no blank heard between (not if the same)
  const first = [];
  const end = [];
  const sungEnd = [];
  pangtis.forEach((words) => {
    const from = letter.length;
    const add = (id, starts, ends) => {
      const before = letter.length - 2;
      direct.push(id !== blank && before >= from && letter[before] !== id ? 1 : 0);
      letter.push(id);
      wordStart.push(starts ? 1 : 0);
      wordEnd.push(ends ? 1 : 0);
    };
    first.push(from);
    add(blank, false, false);
    let sung = -1;
    let marked = false;
    const addWord = (tokens) =>
      tokens.forEach((id, k) => {
        const last = k === tokens.length - 1;
        add(id, k === 0, last);
        add(blank, false, last);
      });
    words.forEach((word) => {
      if (NUMBER.test(word)) {
        marked = true;
        return;
      }
      const letters = [...word]
        .flatMap((ch) => stepsOf(ch, ids))
        .filter((id) => id != null && id !== blank && id !== space);
      if (!letters.length) return;
      addWord([space, ...letters]);
      if (!marked) sung = letter.length - 1;
    });
    if (letter.length === from + 1) addWord([space]); // a pangti with no words
    end.push(letter.length);
    sungEnd.push(sung < 0 ? letter.length - 1 : sung);
  });
  return {
    letter: Int32Array.from(letter),
    wordStart: Uint8Array.from(wordStart),
    wordEnd: Uint8Array.from(wordEnd),
    direct: Uint8Array.from(direct),
    first: Int32Array.from(first),
    end: Int32Array.from(end),
    sungEnd: Int32Array.from(sungEnd),
  };
}

// The best way of singing some pangtis, frame by frame: the best score, and its tag, of being at
// each step of each pangti, or of holding a pangti while something else is sung. Whoever uses it
// says how a pangti is entered (`enter`, `enterTag`) and what else may be sung.
class Singing {
  constructor(paths, costs, { blank, space }) {
    const steps = paths.letter.length;
    const lines = paths.first.length;
    Object.assign(this, { paths, costs, blank, space, lines });
    this.at = new Float64Array(steps).fill(NEVER);
    this.tag = new Int32Array(steps);
    this.wasAt = new Float64Array(steps); // the same one frame earlier
    this.wasTag = new Int32Array(steps);
    this.held = new Float64Array(lines);
    this.heldTag = new Int32Array(lines);
    this.leave = new Float64Array(lines); // the best score of leaving each pangti now
    this.leaveTag = new Int32Array(lines);
    this.any = 0; // the pangti that is best left
  }

  // A new frame begins: what leaving each pangti scores, at the end of a word or from the held
  // state.
  begin() {
    const { at, tag, leave, leaveTag } = this;
    const { first, end, sungEnd, wordEnd } = this.paths;
    const { leaveOther, leaveEarly } = this.costs;
    for (let l = 0; l < this.lines; l += 1) {
      leave[l] = this.held[l] - leaveOther;
      leaveTag[l] = this.heldTag[l];
      for (let s = first[l]; s < end[l]; s += 1) {
        if (wordEnd[s]) {
          const v = at[s] - (s >= sungEnd[l] - 1 ? 0 : leaveEarly);
          if (v > leave[l]) {
            leave[l] = v;
            leaveTag[l] = tag[s];
          }
        }
      }
    }
    this.any = topOf(leave);
    [this.at, this.wasAt] = [this.wasAt, this.at];
    [this.tag, this.wasTag] = [this.wasTag, this.tag];
  }

  // Pangti `l` over this frame, in which each letter costs `cost`. Returns the step of its best
  // path.
  sing(l, cost) {
    const { at, tag, wasAt, wasTag, enter, enterTag, blank, space } = this;
    const { letter, wordStart, direct, first, end } = this.paths;
    const { again, noSpace, enterLate } = this.costs;
    const start = first[l];
    const stop = end[l];
    let best = start;
    for (let s = start; s < stop; s += 1) {
      const id = letter[s];
      const one = id !== blank && id !== space ? 1 : 0;
      let v = wasAt[s];
      let n = wasTag[s];
      if (s > start && wasAt[s - 1] > v) {
        v = wasAt[s - 1];
        n = wasTag[s - 1] + one;
      }
      if (direct[s] && wasAt[s - 2] > v) {
        v = wasAt[s - 2];
        n = wasTag[s - 2] + one;
      }
      if (id !== blank) {
        if (s + 1 < stop && wasAt[s + 1] - again > v) {
          v = wasAt[s + 1] - again;
          n = wasTag[s + 1];
        }
        // A word can be entered at its space, or at its first letter when the space was not heard.
        const spaceAt = wordStart[s] ? s : s - 2;
        if (spaceAt > start && wordStart[spaceAt]) {
          const into =
            (spaceAt === start + 1 ? enter : enter - enterLate) - (spaceAt === s ? 0 : noSpace);
          if (into > v) {
            v = into;
            n = enterTag + one;
          }
        }
      }
      at[s] = v + cost[id];
      tag[s] = lettersOf(n) > MOST_LETTERS ? n - 1 : n;
      if (at[s] > at[best]) best = s;
    }
    return best;
  }

  // The best path of pangti `l` now: { score, tag }. A pangti just entered counts less until some
  // of its letters were heard.
  best(l) {
    const { proof, proofLetters } = this.costs;
    const { first, end } = this.paths;
    const unproven = (tag) => proof * Math.max(0, 1 - lettersOf(tag) / proofLetters);
    let tag = this.heldTag[l];
    let score = this.held[l] - unproven(tag);
    for (let s = first[l]; s < end[l]; s += 1) {
      const v = this.at[s] - unproven(this.tag[s]);
      if (v > score) {
        score = v;
        tag = this.tag[s];
      }
    }
    return { score, tag };
  }
}

module.exports = {
  COSTS,
  HEADING,
  MOST_LETTERS,
  NEVER,
  SPACE,
  Singing,
  TAG,
  buildPaths,
  letterIds,
  price,
  rahaoPangtis,
  topOf,
};
