const test = require('node:test');
const assert = require('node:assert');
const { fitSlide, SCALE, SMALLEST } = require('../../www/main/viewer/utils/auto-fit');

// A slide of 1000 x 800 with margins of 20, whose lines are as high as their letters make them.
// `sizes` counts how often its text was given another size.
const slideWith = (lines, { width = 1000, clientHeight = 800 } = {}) => {
  const vars = {};
  const slide = {
    clientHeight,
    clientWidth: 1000,
    css: { paddingTop: '20px', paddingBottom: '20px' },
    sizes: 0,
    style: {
      setProperty: (name, value) => {
        vars[name] = value;
        slide.sizes += 1;
      },
      removeProperty: (name) => delete vars[name],
    },
    scale: () => vars[SCALE] ?? 1,
    get scrollWidth() {
      return Math.max(1000, width * slide.scale());
    },
  };
  slide.children = lines.map(({ height, scrolls }) => ({
    css: { marginTop: '10px', marginBottom: '10px', overflowY: scrolls ? 'auto' : 'visible' },
    // a line with its own scrollbar takes what room there is
    getBoundingClientRect: () => ({ height: scrolls ? 300 : height * slide.scale() }),
    clientHeight: 300,
    clientWidth: 1000,
    scrollWidth: 1000,
    get scrollHeight() {
      return Math.max(300, height * slide.scale());
    },
  }));
  return slide;
};
global.getComputedStyle = (el) => el.css;
const room = 800 - 40;
const used = (slide, heights) => heights.reduce((sum, h) => sum + h * slide.scale() + 20, 0);

test('a slide that fits keeps the chosen sizes, up to the last pixel', () => {
  const slide = slideWith([{ height: 500 }, { height: 220 }]);
  fitSlide(slide);
  assert.strictEqual(slide.scale(), 1);
  assert.strictEqual(slide.sizes, 0);
});

test('a slide that does not fit gets smaller, no more than it has to', () => {
  const heights = [600, 300, 300];
  const slide = slideWith(heights.map((height) => ({ height })));
  fitSlide(slide);
  assert.ok(slide.scale() < 1);
  assert.ok(used(slide, heights) <= room + 1);
  assert.ok(used(slide, heights) > room - 1200 * 0.011, 'the next bigger step would not fit');
  assert.ok(slide.sizes <= 9, `${slide.sizes} sizes tried`);
});

test('a word wider than the slide makes it smaller too', () => {
  const slide = slideWith([{ height: 100 }], { width: 1250 });
  fitSlide(slide);
  assert.ok(Math.abs(slide.scale() - 0.8) < 0.011, `${slide.scale()}`);
});

test('a line that would need its own scrollbar is made to fit', () => {
  const slide = slideWith([{ height: 600, scrolls: true }]);
  fitSlide(slide);
  assert.ok(600 * slide.scale() <= 301);
});

test('the size is worked out afresh each time: the next pangti is back at full size', () => {
  const slide = slideWith([{ height: 1500 }]);
  fitSlide(slide);
  const first = slide.scale();
  assert.ok(first < 1);
  fitSlide(slide);
  assert.strictEqual(slide.scale(), first);
  slide.children = slideWith([{ height: 200 }]).children;
  fitSlide(slide);
  assert.strictEqual(slide.scale(), 1);
});

test('far too much text stops at the smallest size, and a hidden slide is left alone', () => {
  const slide = slideWith([{ height: 100000 }]);
  fitSlide(slide);
  assert.ok(Math.abs(slide.scale() - SMALLEST) < 1e-9);
  const hidden = slideWith([{ height: 1500 }], { clientHeight: 0 });
  fitSlide(hidden);
  assert.strictEqual(hidden.scale(), 1);
});
