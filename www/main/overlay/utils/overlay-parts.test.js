const test = require('node:test');
const assert = require('node:assert');
const { overlayValue } = require('../../../obs/overlay-parts');

const untouched = { textColor: '#111111', textFont: 'Muli', textSize: 3 };

test('untouched parts look as they did before they had settings', () => {
  const shown = (layout, more = {}) =>
    ['showTranslation', 'showPunjabi', 'showTransliterationLine'].map((name) =>
      overlayValue(name, { ...untouched, layout, ...more }),
    );
  assert.deepStrictEqual(shown('split'), [true, true, true]);
  assert.deepStrictEqual(shown('vertical'), [true, true, true]);
  assert.deepStrictEqual(shown('classic'), [true, false, false]);
  assert.deepStrictEqual(shown('bottom'), [true, false, false]);
  // the earlier transliteration switch, for the top and bottom layouts only
  assert.deepStrictEqual(shown('top', { showTransliteration: true }), [true, false, true]);
  assert.deepStrictEqual(shown('classic', { showTransliteration: true }), [true, false, false]);
  assert.strictEqual(overlayValue('punjabiSize', { ...untouched, punjabiSize: null }), 3);
});

test('a choice wins over the layout, also when it is off or zero', () => {
  assert.strictEqual(overlayValue('showPunjabi', { layout: 'split', showPunjabi: false }), false);
  assert.strictEqual(overlayValue('showPunjabi', { layout: 'classic', showPunjabi: true }), true);
  assert.strictEqual(overlayValue('sideSpace', { sideSpace: 0 }), 0);
  assert.strictEqual(overlayValue('punjabiSize', { ...untouched, punjabiSize: 7 }), 7);
});
