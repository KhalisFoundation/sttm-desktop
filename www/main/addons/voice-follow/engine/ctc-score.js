// How well a sequence of tokens explains a stretch of letter scores ({ data, frames, C }): the
// log-likelihood of all its alignments (CTC), a frame.
const { BLANK } = require('./infer');

const logAdd = (x, y) => {
  const m = Math.max(x, y);
  return m === -Infinity ? m : m + Math.log(Math.exp(x - m) + Math.exp(y - m));
};

function ctcScore({ data, frames, C }, tokens) {
  if (!frames || !tokens.length) return -50;
  // A blank before, between and after the tokens.
  const letter = new Int32Array(2 * tokens.length + 1).fill(BLANK);
  tokens.forEach((id, i) => {
    letter[2 * i + 1] = id;
  });
  let at = Float64Array.from(letter, (id) => data[id]);
  for (let t = 1; t < frames; t += 1) {
    const was = at;
    at = was.map((v, s) => {
      let sum = s > 0 ? logAdd(v, was[s - 1]) : v;
      // from one token straight to the next, when they differ
      if (s > 1 && letter[s] !== BLANK && letter[s] !== letter[s - 2])
        sum = logAdd(sum, was[s - 2]);
      return data[t * C + letter[s]] + sum;
    });
  }
  return at.reduce(logAdd) / frames;
}

module.exports = { ctcScore };
