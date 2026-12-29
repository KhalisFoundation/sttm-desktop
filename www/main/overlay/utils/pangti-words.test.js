const test = require('node:test');
const assert = require('node:assert');
const { pangtiHtml } = require('../../../obs/pangti-words');
const { overlayValue } = require('../../../obs/overlay-parts');

// Stand-ins, not Gurbani: only how the words are put next to each other is tested.
const text = 'one two <> four&';
const visraam = '{"sttm2":[{"p":1,"t":"v"}],"sttm":[{"p":3,"t":"y"}],"igurbani":{}}';
const words = (html) => html.match(/<span[^>]*>[^<]*<\/span>/g);
const shown = (html) =>
  html
    .replace(/<[^>]*>/g, '')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&');

test('every word stays whole and as given, with its spaces or as Larivaar', () => {
  assert.strictEqual(shown(pangtiHtml(text)), text);
  const larivaar = pangtiHtml(text, { larivaar: true });
  assert.strictEqual(shown(larivaar), 'onetwo<>four&');
  assert.strictEqual(words(larivaar).length, 4);
  assert.strictEqual(larivaar.split('<wbr>').length, 4);
});

test('Larivaar Assist makes every other word lighter, only in Larivaar', () => {
  const light = (options) => words(pangtiHtml(text, options)).map((w) => w.includes('light-word'));
  assert.deepStrictEqual(light({ larivaar: true, assist: true }), [false, true, false, true]);
  assert.deepStrictEqual(light({ assist: true }), [false, false, false, false]);
});

test('vishraams come from the chosen source, and only when they are on', () => {
  const marks = (options) =>
    words(pangtiHtml(text, { visraam, ...options })).map(
      (w) => (w.match(/vishraam-(\w)/) || [])[1] || '',
    );
  assert.deepStrictEqual(marks({}), ['', '', '', '']);
  assert.deepStrictEqual(marks({ vishraam: true }), ['', 'v', '', '']);
  assert.deepStrictEqual(marks({ vishraam: true, source: 'sttm' }), ['', '', '', 'y']);
  assert.deepStrictEqual(marks({ vishraam: true, source: 'igurbani' }), ['', '', '', '']);
  assert.deepStrictEqual(marks({ vishraam: true, visraam: '' }), ['', '', '', '']);
  assert.deepStrictEqual(marks({ vishraam: true, larivaar: true, assist: true })[1], 'v');
});

test('vishraam colors nobody has chosen can be read on the background', () => {
  const color = (bgColor) => overlayValue('vishraamColor', { bgColor });
  assert.strictEqual(color('#000000'), color('#000'));
  assert.notStrictEqual(color('#000000'), color('#ffffff'));
  assert.strictEqual(overlayValue('vishraamColor', { vishraamColor: '#123456' }), '#123456');
});
