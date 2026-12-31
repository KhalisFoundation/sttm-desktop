// Scrolling for the Akhand Paath view (every pangti of the Shabad in one list).
//
// One place decides how the list moves, so each step looks the same:
//   - the next pangti glides to the top of the screen, the same ease every time, so the
//     pangtis that follow are on screen below it. With Scroll Position: Center in Settings
//     (akhand-scroll-position) its Gurbani line goes to the middle, the pangti before it above;
//   - a new Shabad (a new list) is shown at its place at once. Gliding there showed the
//     new Shabad at the old Shabad's scroll position first, then travelled up to the top;
//   - a move back to an earlier pangti (the asthai) or ahead glides too, a little longer the
//     further it is. Only a move of more than eight screens is at once.
// Steps that come faster than the glide (a held arrow key, quick clicks) must not leave the pangti
// off the screen: the glide goes on without slowing down first, and one that is far behind catches up.
// The glide does not look at the computer's own "reduce motion" setting (Windows: Animation effects
// off): the sevadaar chose a view that scrolls, and with that setting every pangti jumped.

// Long enough to read as one calm movement, short enough to arrive before the next pangti.
const GLIDE_MS = 650;
// A longer move takes longer, up to this.
const LONGEST_GLIDE_MS = 1200;
// Up to this many screen heights is an ordinary step.
const STEP_SCREENS = 1.5;
// Further than this many screen heights is a jump, not a glide.
const FAR_SCREENS = 8;
// When steps keep interrupting each other and the glide is this many screen heights from its place,
// the next one catches up at once.
const BEHIND_SCREENS = 0.5;
// How long a newly shown list is kept in place while its rows finish drawing.
const SETTLE_MS = 1500;

// Slow start, slow stop.
const ease = (t) => (t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2);
// Already moving: goes on at once, slow stop.
const easeOn = (t) => 1 - (1 - t) ** 3;

// The scroll position that puts the pangti at the top of the box, `offset` px down: where the
// first pangti of the list sits before any scrolling, so the space the sevadaar set above it is
// kept. A pangti that would run past the bottom from there moves up, as far as the top edge.
// Kept inside what the box can scroll, so the last pangtis stay at the end of the list.
const topOfScreen = ({ rowTop, rowHeight, offset, boxHeight, scrollTop, maxTop }) => {
  const at = Math.max(0, Math.min(offset, boxHeight - rowHeight));
  return Math.max(0, Math.min(maxTop, Math.round(scrollTop + rowTop - at)));
};

// Scroll Position: Center. The Gurbani line in the middle of the box, the pangti before it above. A line
// taller than the box starts at the top of it.
const centerOfScreen = ({ lineTop, lineHeight, boxHeight, scrollTop, maxTop }) => {
  const at = Math.max(0, (boxHeight - lineHeight) / 2);
  return Math.max(0, Math.min(maxTop, Math.round(scrollTop + lineTop - at)));
};

const isFar = (from, to, boxHeight) => Math.abs(to - from) > boxHeight * FAR_SCREENS;

const isBehind = (from, goal, boxHeight) => Math.abs(goal - from) > boxHeight * BEHIND_SCREENS;

const glideMs = (from, to, boxHeight) => {
  const screens = Math.abs(to - from) / boxHeight;
  const further = Math.max(0, screens - STEP_SCREENS) / (FAR_SCREENS - STEP_SCREENS);
  return Math.round(GLIDE_MS + Math.min(1, further) * (LONGEST_GLIDE_MS - GLIDE_MS));
};

// The element that scrolls the list: the nearest one above the pangti with more content
// than height, else the page itself.
const scrollBox = (el) => {
  const page = document.scrollingElement || document.documentElement;
  let node = el.parentElement;
  while (node && node !== document.body && node !== page) {
    if (node.scrollHeight > node.clientHeight + 1) {
      const { overflowY } = window.getComputedStyle(node);
      if (overflowY !== 'visible') return node;
    }
    node = node.parentElement;
  }
  return page;
};

const measure = (el, box) => {
  const page = document.scrollingElement || document.documentElement;
  const rect = el.getBoundingClientRect();
  const isPage = box === page;
  const boxTop = isPage ? 0 : box.getBoundingClientRect().top;
  const boxHeight = isPage ? window.innerHeight : box.clientHeight;
  const line = (el.querySelector('.slide-gurbani') || el).getBoundingClientRect();
  // The rows are siblings: the first one shows where the list starts.
  const firstTop = el.parentElement.firstElementChild.getBoundingClientRect().top;
  return {
    rowTop: rect.top - boxTop,
    rowHeight: rect.height,
    lineTop: line.top - boxTop,
    lineHeight: line.height,
    offset: firstTop - boxTop + box.scrollTop,
    boxHeight,
    scrollTop: box.scrollTop,
    maxTop: Math.max(0, box.scrollHeight - boxHeight),
  };
};

// Where the list goes for this pangti (el: its row, the Gurbani line with its translations).
const targetTop = (m, center) => (center ? centerOfScreen(m) : topOfScreen(m));

// 'instant' so the page's own CSS smooth scrolling never runs under the glide.
const place = (box, top) => box.scrollTo({ top, behavior: 'instant' });

const createVerseScroller = () => {
  let frame = 0;
  let settle = 0;
  // While a newly shown list is still drawing, every move is at once (see jump).
  let drawingUntil = 0;
  // The glide that is running: where it goes, how much of its time is over, and whether it
  // interrupted the one before it.
  let running = null;
  const stop = () => {
    if (frame) cancelAnimationFrame(frame);
    if (settle) clearTimeout(settle);
    frame = 0;
    settle = 0;
    running = null;
  };

  // Show the pangti at once. Its translations (and those of every row above it) are drawn a
  // moment after the pangti, which pushes it down the list, so for a short while it is put
  // back in place on every frame, before the screen is painted: the push is never seen.
  const holdAt = (el, center) => {
    stop();
    const put = () => {
      if (!el.isConnected) return;
      const box = scrollBox(el);
      const m = measure(el, box);
      const to = targetTop(m, center);
      if (to !== m.scrollTop) place(box, to);
    };
    put();
    const hold = () => {
      put();
      frame = requestAnimationFrame(hold);
    };
    frame = requestAnimationFrame(hold);
    settle = setTimeout(
      () => {
        stop();
        put();
      },
      Math.max(0, drawingUntil - Date.now()),
    );
  };
  const jump = (el, center) => {
    drawingUntil = Date.now() + SETTLE_MS;
    holdAt(el, center);
  };

  const glide = (el, center) => {
    // A step that arrives while the list is still drawing (the pangti named a moment after
    // the list was shown): a glide would aim at a place that the drawing then moves. The
    // drawing time is not extended, so steps close together still glide once it is over.
    if (Date.now() < drawingUntil) {
      holdAt(el, center);
      return;
    }
    const last = running;
    stop();
    if (!el.isConnected) return;
    const box = scrollBox(el);
    const m = measure(el, box);
    const from = m.scrollTop;
    const to = targetTop(m, center);
    if (to === from) return;
    // A window nobody can see draws no frames, so a glide there would never move.
    const unseen = document.visibilityState !== 'visible';
    const behind = !!last && last.interrupted && isBehind(from, last.to, m.boxHeight);
    if (unseen || behind || isFar(from, to, m.boxHeight)) {
      place(box, to);
      return;
    }
    const ms = glideMs(from, to, m.boxHeight);
    // A glide that has nearly arrived is slow again, so the next one starts gently as usual.
    const interrupted = !!last && last.t < 0.8;
    const curve = interrupted ? easeOn : ease;
    running = { to, t: 0, interrupted };
    let start = 0;
    const step = (now) => {
      if (!start) start = now;
      const t = Math.min(1, (now - start) / ms);
      // Aim at where the pangti is now, in case the list changed size under the glide.
      running = { to, t, interrupted };
      const aim = el.isConnected ? targetTop(measure(el, box), center) : to;
      place(box, from + (aim - from) * curve(t));
      if (t < 1) {
        frame = requestAnimationFrame(step);
      } else {
        stop();
      }
    };
    frame = requestAnimationFrame(step);
    // If the frames stop part-way (the window was covered or minimised), still arrive.
    settle = setTimeout(() => {
      stop();
      place(box, el.isConnected ? targetTop(measure(el, box), center) : to);
    }, ms + 250);
  };

  return { jump, glide, stop };
};

module.exports = {
  createVerseScroller,
  topOfScreen,
  centerOfScreen,
  isFar,
  isBehind,
  glideMs,
  ease,
  easeOn,
  GLIDE_MS,
  LONGEST_GLIDE_MS,
  FAR_SCREENS,
};
