const test = require('node:test');
const assert = require('node:assert');
const {
  createVerseScroller,
  topOfScreen,
  centerOfScreen,
  isFar,
  glideMs,
  ease,
} = require('./verse-scroll');
const { categories, settings } = require('../../../configs/user-settings.json');
const strings = require('../../../locales/en.json').SETTINGS;

const box = { boxHeight: 800, scrollTop: 1000, maxTop: 5000, offset: 20 };

test('a pangti is placed at the top of the screen, where the first one sits', () => {
  const top = topOfScreen({ ...box, rowTop: 700, rowHeight: 100 });
  assert.strictEqual(1000 + 700 - top, 20);
});

test('two pangtis that fit the screen are both on it, whichever is being read', () => {
  for (let height = 60; height <= 390; height += 30) {
    const top = topOfScreen({ ...box, rowTop: 400, rowHeight: height });
    const at = 1000 + 400 - top;
    assert.ok(at >= 0 && at + 2 * height <= 800, `${height}`);
  }
});

test('the first pangti of a Shabad leaves the list at its top', () => {
  assert.strictEqual(topOfScreen({ ...box, scrollTop: 0, rowTop: 20, rowHeight: 200 }), 0);
});

test('the last pangti stops at the end of the list', () => {
  const top = topOfScreen({ ...box, scrollTop: 2900, maxTop: 3000, rowTop: 600, rowHeight: 200 });
  assert.strictEqual(top, 3000);
});

test('a pangti that does not fit under the space above it moves up, never past the top', () => {
  const nearly = topOfScreen({ ...box, offset: 100, rowTop: 300, rowHeight: 750 });
  assert.strictEqual(1000 + 300 - nearly, 50);
  const taller = topOfScreen({ ...box, offset: 100, rowTop: 300, rowHeight: 900 });
  assert.strictEqual(1000 + 300 - taller, 0);
});

test('center: the Gurbani line is in the middle; the ends of the list and a tall line hold', () => {
  const line = { ...box, lineTop: 700, lineHeight: 100 };
  assert.strictEqual(centerOfScreen(line), 1350); // its top is then 350 down: (800 - 100) / 2
  assert.strictEqual(centerOfScreen({ ...line, scrollTop: 0, lineTop: 20 }), 0);
  assert.strictEqual(centerOfScreen({ ...line, scrollTop: 4900 }), 5000);
  assert.strictEqual(centerOfScreen({ ...line, lineTop: 300, lineHeight: 900 }), 1300);
});

test('Scroll Position: below Akhand Paatth View, only while that is on, top unless chosen', () => {
  const shown = categories['display-options'].settings;
  assert.strictEqual(shown.indexOf('akhand-scroll-position'), shown.indexOf('akhandpatt') + 1);
  const setting = settings['akhand-scroll-position'];
  assert.strictEqual(setting.initialValue, 'top');
  assert.deepStrictEqual([setting.condition, setting.conditionValue], ['akhandpatt', true]);
  assert.deepStrictEqual(Object.keys(setting.options), ['top', 'center']);
  [setting.title, ...Object.values(setting.options)].forEach((key) => assert.ok(strings[key], key));
});

test('a move inside the Shabad glides, only a very far one does not', () => {
  assert.strictEqual(isFar(0, 400, 800), false);
  assert.strictEqual(isFar(3000, 0, 800), false); // back to the asthai
  assert.strictEqual(isFar(0, 6400, 800), false);
  assert.strictEqual(isFar(0, 6401, 800), true);
});

test('a step always takes the same time, a longer move a little more', () => {
  assert.strictEqual(glideMs(0, 300, 800), 650);
  assert.strictEqual(glideMs(1200, 0, 800), 650);
  assert.ok(glideMs(0, 3000, 800) > 650 && glideMs(0, 3000, 800) < 1200);
  assert.strictEqual(glideMs(0, 6400, 800), 1200);
});

test('the glide starts and stops gently and ends exactly at its place', () => {
  assert.strictEqual(ease(0), 0);
  assert.strictEqual(ease(1), 1);
  assert.strictEqual(ease(0.5), 0.5);
  assert.ok(ease(0.1) < 0.1);
  assert.ok(ease(0.9) > 0.9);
  for (let t = 0; t < 1; t += 0.05) assert.ok(ease(t + 0.05) >= ease(t));
});

// A list of 40 rows of 240 px in a window of 800 px, on a clock that the test moves by itself.
const withList = (run) => {
  const names = [
    'window',
    'document',
    'requestAnimationFrame',
    'cancelAnimationFrame',
    'setTimeout',
    'clearTimeout',
  ];
  const before = names.map((name) => global[name]);
  let now = 0;
  let next = null;
  const page = {
    scrollTop: 0,
    scrollHeight: 40 * 240,
    clientHeight: 800,
    scrollTo: ({ top }) => {
      page.scrollTop = top;
    },
  };
  const body = {};
  const list = { parentElement: body, scrollHeight: 1, clientHeight: 1 };
  const rows = Array.from({ length: 40 }, (_, i) => ({
    isConnected: true,
    parentElement: list,
    // The Gurbani line: the first 80 px of the row, its translations below it.
    querySelector: () => ({
      getBoundingClientRect: () => ({ top: i * 240 - page.scrollTop, height: 80 }),
    }),
    getBoundingClientRect: () => ({ top: i * 240 - page.scrollTop, height: 240 }),
  }));
  [list.firstElementChild] = rows;
  global.window = { innerHeight: 800 };
  global.document = { scrollingElement: page, body, visibilityState: 'visible' };
  global.requestAnimationFrame = (fn) => {
    next = fn;
    return 1;
  };
  global.cancelAnimationFrame = () => {
    next = null;
  };
  // Only the scroller's safety net for a window that stops drawing; this one always draws.
  global.setTimeout = () => 1;
  global.clearTimeout = () => {};
  // Lets the time pass, a frame every 16 ms, and calls seen() after each one.
  const pass = (ms, seen = () => {}) => {
    for (let gone = 0; gone < ms; gone += 16) {
      now += 16;
      const fn = next;
      next = null;
      if (fn) fn(now);
      seen();
    }
  };
  try {
    run({ page, rows, pass, scroller: createVerseScroller() });
  } finally {
    names.forEach((name, i) => {
      global[name] = before[i];
    });
  }
};

[33, 100, 200, 400].forEach((gap) => {
  test(`a step every ${gap} ms never leaves the pangti off the screen`, () => {
    withList(({ page, rows, pass, scroller }) => {
      for (let i = 1; i <= 30; i += 1) {
        scroller.glide(rows[i]);
        pass(gap, () => {
          const { top } = rows[i].getBoundingClientRect();
          assert.ok(top < 800, `pangti ${i} is ${Math.round(top)} px down a window of 800`);
        });
      }
      pass(1500);
      assert.strictEqual(page.scrollTop, 30 * 240);
    });
  });
});

test('a step, and the move back to the asthai, glide and do not jump', () => {
  withList(({ page, rows, pass, scroller }) => {
    [1, 14, 2].forEach((i) => {
      const from = page.scrollTop;
      let last = from;
      let biggest = 0;
      scroller.glide(rows[i]);
      pass(1500, () => {
        biggest = Math.max(biggest, Math.abs(page.scrollTop - last));
        last = page.scrollTop;
      });
      assert.strictEqual(page.scrollTop, i * 240);
      assert.ok(biggest < Math.abs(i * 240 - from) * 0.1, `moved ${biggest} px in one frame`);
    });
  });
});

test('a step during the move back to the asthai goes on gliding', () => {
  withList(({ page, rows, pass, scroller }) => {
    page.scrollTo({ top: 14 * 240 });
    scroller.glide(rows[1]);
    pass(300);
    let last = page.scrollTop;
    let biggest = 0;
    scroller.glide(rows[2]);
    pass(1500, () => {
      biggest = Math.max(biggest, Math.abs(page.scrollTop - last));
      last = page.scrollTop;
    });
    assert.strictEqual(page.scrollTop, 2 * 240);
    assert.ok(biggest < 400, `moved ${biggest} px in one frame`);
  });
});

test('center: a jump, a step and a change of the setting put the Gurbani line in the middle', () => {
  withList(({ page, rows, pass, scroller }) => {
    const middle = (i) => i * 240 - (800 - 80) / 2;
    const { now } = Date;
    let clock = 0;
    Date.now = () => clock;
    try {
      scroller.jump(rows[5], true);
      assert.strictEqual(page.scrollTop, middle(5));
      clock = 5000; // the list has finished drawing
      scroller.glide(rows[6], true);
      pass(1500);
      assert.strictEqual(page.scrollTop, middle(6));
      scroller.glide(rows[6], false);
      pass(1500);
      assert.strictEqual(page.scrollTop, 6 * 240);
      scroller.glide(rows[6], true);
      pass(1500);
      assert.strictEqual(page.scrollTop, middle(6));
    } finally {
      Date.now = now;
    }
  });
});
