const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const babel = require('@babel/core');

const file = path.join(__dirname, 'results-translit.js');
const { code } = babel.transformSync(fs.readFileSync(file, 'utf8'), {
  filename: file,
  configFile: false,
  babelrc: false,
  presets: [[require.resolve('@babel/preset-env'), { targets: { node: 'current' } }]],
});
const mod = { exports: {} };
// eslint-disable-next-line no-new-func
new Function('require', 'module', 'exports', code)(require, mod, mod.exports);
const { default: resultsTranslit, resultsTranslitChoice } = mod.exports;

test('the saved choice: none unless chosen, and the old switch on is English', () => {
  assert.deepEqual(['none', 'english', 'hindi'].map(resultsTranslitChoice), [
    'none',
    'english',
    'hindi',
  ]);
  assert.equal(resultsTranslitChoice(true), 'english');
  [false, undefined, null, 'other'].forEach((saved) =>
    assert.equal(resultsTranslitChoice(saved), 'none'),
  );
});

test('a pangti in the chosen transliteration', () => {
  const pangti = 'siqgur pRswid ]';
  assert.equal(resultsTranslit(pangti, 'none'), '');
  assert.equal(resultsTranslit('', 'hindi'), '');
  assert.match(resultsTranslit(pangti, 'english'), /^satigur prasaadh/);
  assert.match(resultsTranslit(pangti, 'hindi'), /^सतिगुर प्रसादि/);
});
