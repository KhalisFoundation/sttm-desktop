/* eslint-disable no-restricted-syntax, no-continue */
// Text for people to read: CTC beam search with an allowed-word list, the same decoder as decode.py
// in the model's Hugging Face repo (words.txt there: every word of the bani corpus, no counts).
//
// Audio scores only, plus one rule: a word that is not in the list costs WORD_PENALTY. There are no
// word or phrase frequencies, so only the audio chooses between two listed words. A word outside the
// list is still written when the audio is clear enough.
const BEAM = 32;
const WORD_PENALTY = 8;
const TOP_PIECES = 12;
const MIN_LOG_PROB = -9;
const WORD_START = '▁';

function logAdd(a, b) {
  const hi = Math.max(a, b);
  const lo = Math.min(a, b);
  return lo === -Infinity ? hi : hi + Math.log1p(Math.exp(lo - hi));
}

// Ids of the row's most likely pieces above MIN_LOG_PROB: no blank, no <unk> (id 0).
function topPieces(lp, offset, blank) {
  const top = [];
  for (let k = 1; k < blank; k += 1) {
    const v = lp[offset + k];
    if (v <= MIN_LOG_PROB || (top.length === TOP_PIECES && v <= lp[offset + top[top.length - 1]]))
      continue;
    let at = top.length;
    while (at > 0 && lp[offset + top[at - 1]] < v) at -= 1;
    top.splice(at, 0, k);
    if (top.length > TOP_PIECES) top.pop();
  }
  return top;
}

// lp: log-probs [frames x vocab], the blank is the last id. Decodes frames [from, frames).
function beamText(lp, from, frames, vocab, pieces, words) {
  const blank = vocab - 1;
  const known = new Map();
  const lastWordCost = (text) => {
    const word = text.slice(text.lastIndexOf(WORD_START) + 1);
    if (!word) return 0;
    if (!known.has(word)) known.set(word, words.has(word.normalize('NFC')) ? 0 : WORD_PENALTY);
    return known.get(word);
  };
  // One hypothesis per (text, last piece): b = log p ending in blank, p = ending in the piece,
  // cost = of its finished words.
  let hyps = [{ text: '', last: -1, b: 0, p: -Infinity, cost: 0 }];
  for (let t = from; t < frames; t += 1) {
    const o = t * vocab;
    const top = topPieces(lp, o, blank);
    const grown = new Map();
    const at = (text, last, cost) => {
      const key = `${last} ${text}`;
      let h = grown.get(key);
      if (!h) {
        h = { text, last, b: -Infinity, p: -Infinity, cost };
        grown.set(key, h);
      }
      return h;
    };
    for (const h of hyps) {
      const total = logAdd(h.b, h.p);
      const same = at(h.text, h.last, h.cost);
      same.b = logAdd(same.b, total + lp[o + blank]);
      if (h.last >= 0) same.p = logAdd(same.p, h.p + lp[o + h.last]);
      for (const i of top) {
        const source = i === h.last ? h.b : total; // a repeated piece needs a blank in between
        if (source === -Infinity) continue;
        const cost = pieces[i].startsWith(WORD_START) ? h.cost + lastWordCost(h.text) : h.cost;
        const next = at(h.text + pieces[i], i, cost);
        next.p = logAdd(next.p, source + lp[o + i]);
      }
    }
    hyps = [...grown.values()]
      .map((h) => [logAdd(h.b, h.p) - h.cost, h])
      .sort((x, y) => y[0] - x[0])
      .slice(0, BEAM)
      .map((x) => x[1]);
  }
  const totals = new Map();
  for (const h of hyps) {
    const score = logAdd(h.b, h.p) - h.cost - lastWordCost(h.text);
    totals.set(h.text, logAdd(totals.has(h.text) ? totals.get(h.text) : -Infinity, score));
  }
  let best = '';
  let bestScore = -Infinity;
  for (const [text, score] of totals) {
    if (score > bestScore) {
      best = text;
      bestScore = score;
    }
  }
  return best.normalize('NFC').replace(/▁/g, ' ').trim();
}

module.exports = { beamText };
