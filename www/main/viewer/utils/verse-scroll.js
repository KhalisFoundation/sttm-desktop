// Scrolling for the Akhand Paath view (every pangti of the Shabad in one list).
//
// One place decides how the list moves, so each step looks the same:
//   - the next pangti glides to the top of the screen, the same ease every time, so the
//     pangtis that follow are on screen below it;
//   - a new Shabad (a new list) is shown at its place at once. Gliding there showed the
//     new Shabad at the old Shabad's scroll position first, then travelled up to the top;
//   - a far move inside one list (a jump of more than a screen and a half) is also at once.

// Long enough to read as one calm movement, short enough to arrive before the next pangti.
const GLIDE_MS = 650;
// Further than this many screen heights is a jump, not a step.
const FAR_SCREENS = 1.5;
// How long a newly shown list is kept in place while its rows finish drawing.
const SETTLE_MS = 1500;

// Slow start, slow stop.
const ease = (t) => (t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2);

// The scroll position that puts the pangti at the top of the box, `offset` px down: where the
// first pangti of the list sits before any scrolling, so the space the sevadaar set above it is
// kept. A pangti that would run past the bottom from there moves up, as far as the top edge.
// Kept inside what the box can scroll, so the last pangtis stay at the end of the list.
const topOfScreen = ({ rowTop, rowHeight, offset, boxHeight, scrollTop, maxTop }) => {
  const at = Math.max(0, Math.min(offset, boxHeight - rowHeight));
  return Math.max(0, Math.min(maxTop, Math.round(scrollTop + rowTop - at)));
};

const isFar = (from, to, boxHeight) => Math.abs(to - from) > boxHeight * FAR_SCREENS;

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
  // The rows are siblings: the first one shows where the list starts.
  const firstTop = el.parentElement.firstElementChild.getBoundingClientRect().top;
  return {
    rowTop: rect.top - boxTop,
    rowHeight: rect.height,
    offset: firstTop - boxTop + box.scrollTop,
    boxHeight,
    scrollTop: box.scrollTop,
    maxTop: Math.max(0, box.scrollHeight - boxHeight),
  };
};

// 'instant' so the page's own CSS smooth scrolling never runs under the glide.
const place = (box, top) => box.scrollTo({ top, behavior: 'instant' });

const createVerseScroller = () => {
  let frame = 0;
  let settle = 0;
  // While a newly shown list is still drawing, every move is at once (see jump).
  let drawingUntil = 0;
  const stop = () => {
    if (frame) cancelAnimationFrame(frame);
    if (settle) clearTimeout(settle);
    frame = 0;
    settle = 0;
  };

  // Show the pangti at once. Its translations (and those of every row above it) are drawn a
  // moment after the pangti, which pushes it down the list, so for a short while it is put
  // back in place on every frame, before the screen is painted: the push is never seen.
  const holdAt = (el) => {
    stop();
    const put = () => {
      if (!el.isConnected) return;
      const box = scrollBox(el);
      const m = measure(el, box);
      const to = topOfScreen(m);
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
  const jump = (el) => {
    drawingUntil = Date.now() + SETTLE_MS;
    holdAt(el);
  };

  const glide = (el) => {
    // A step that arrives while the list is still drawing (the pangti named a moment after
    // the list was shown): a glide would aim at a place that the drawing then moves. The
    // drawing time is not extended, so steps close together still glide once it is over.
    if (Date.now() < drawingUntil) {
      holdAt(el);
      return;
    }
    stop();
    if (!el.isConnected) return;
    const box = scrollBox(el);
    const m = measure(el, box);
    const from = m.scrollTop;
    const to = topOfScreen(m);
    if (to === from) return;
    const still =
      window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    // A window nobody can see draws no frames, so a glide there would never move.
    const unseen = document.visibilityState !== 'visible';
    if (still || unseen || isFar(from, to, m.boxHeight)) {
      place(box, to);
      return;
    }
    let start = 0;
    const step = (now) => {
      if (!start) start = now;
      const t = Math.min(1, (now - start) / GLIDE_MS);
      // Aim at where the pangti is now, in case the list changed size under the glide.
      const aim = el.isConnected ? topOfScreen(measure(el, box)) : to;
      place(box, from + (aim - from) * ease(t));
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
      place(box, el.isConnected ? topOfScreen(measure(el, box)) : to);
    }, GLIDE_MS + 250);
  };

  return { jump, glide, stop };
};

module.exports = { createVerseScroller, topOfScreen, isFar, ease, GLIDE_MS, FAR_SCREENS };
