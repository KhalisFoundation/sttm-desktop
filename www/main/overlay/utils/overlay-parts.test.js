const test = require('node:test');
const assert = require('node:assert');
const { overlayValue } = require('../../../obs/overlay-parts');

const saved = { textColor: '#111111', textFont: 'Caveat', textSize: 4.5 };

test('parts nobody has changed keep the look they shared with the translation', () => {
  ['punjabi', 'transliteration'].forEach((part) => {
    assert.strictEqual(overlayValue(`${part}Color`, saved), '#111111');
    assert.strictEqual(overlayValue(`${part}Size`, { ...saved, [`${part}Size`]: null }), 4.5);
  });
  assert.strictEqual(overlayValue('transliterationFont', saved), 'Caveat');
  assert.strictEqual(overlayValue('punjabiFont', saved), 'Noto Sans');
});

test('Punjabi and transliteration follow the layout until their switch is used', () => {
  const check = (layouts, untouched) =>
    layouts.forEach((layout) => {
      assert.strictEqual(overlayValue('showTranslation', { ...saved, layout }), true);
      ['showPunjabi', 'showTransliterationLine'].forEach((name) => {
        const shown = (more) => overlayValue(name, { ...saved, layout, ...more });
        assert.strictEqual(shown({}), untouched);
        assert.strictEqual(shown({ [name]: null }), untouched);
        assert.strictEqual(shown({ [name]: true }), true);
        assert.strictEqual(shown({ [name]: false }), false);
      });
    });
  check(['split', 'vertical', 'vertical-left'], true);
  check(['top', 'bottom', 'classic', 'classic-top'], false);
});

test('a choice wins, also when it is off', () => {
  assert.strictEqual(overlayValue('showTranslation', { showTranslation: false }), false);
  assert.strictEqual(overlayValue('punjabiSize', { ...saved, punjabiSize: 7 }), 7);
});
