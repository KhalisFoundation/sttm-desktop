// Akhand Paath view (every pangti of the Shabad or Bani in one list): showing a new list.
//
// A new Shabad or Bani is shown with its current pangti already in the middle of the screen.
// Scrolling there (as the view does from one pangti to the next) showed the new list at the
// top, or at the old list's position, first and then travelled to the pangti: in Asa Di Vaar
// the screen went to the beginning of the Bani at every chhakka.
//
// Moving from one pangti to the next inside the same list is not done here and is unchanged.

// How long a newly shown list is kept in place while its rows finish drawing.
const SETTLE_MS = 1500;

// The scroll position that puts the pangti in the middle of the box (where the view's own
// scrolling puts it), kept inside what the box can scroll.
const centredTop = ({ lineTop, lineHeight, boxHeight, scrollTop, maxTop }) =>
  Math.max(0, Math.min(maxTop, Math.round(scrollTop + lineTop - (boxHeight - lineHeight) / 2)));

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
  return {
    lineTop: rect.top - boxTop,
    lineHeight: rect.height,
    boxHeight,
    scrollTop: box.scrollTop,
    maxTop: Math.max(0, box.scrollHeight - boxHeight),
  };
};

// 'instant' so the page's own CSS smooth scrolling does not run.
const place = (box, top) => box.scrollTo({ top, behavior: 'instant' });

const createVerseScroller = () => {
  let frame = 0;
  let settle = 0;
  // While a newly shown list is still drawing, its current pangti is held in place.
  let drawingUntil = 0;
  const stop = () => {
    if (frame) cancelAnimationFrame(frame);
    if (settle) clearTimeout(settle);
    frame = 0;
    settle = 0;
  };

  // Put the row's pangti in the middle now, and again on every frame until the list has
  // finished drawing: translations (of this row and of every row above it) are drawn a
  // moment after the pangtis and push the pangti down the list. Before the screen is
  // painted, so the push is not seen.
  const holdAt = (row) => {
    stop();
    const put = () => {
      if (!row.isConnected) return;
      // The same element the view's own scrolling centres.
      const el = row.querySelector('.active-viewer-verse') || row;
      const box = scrollBox(el);
      const m = measure(el, box);
      const to = centredTop(m);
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

  // A new list is on screen, with this row current.
  const show = (row) => {
    drawingUntil = Date.now() + SETTLE_MS;
    holdAt(row);
  };

  // Another row of the same list became current. Only acts while the list is still drawing
  // (the pangti named a moment after its Shabad was shown); after that the view's own
  // scrolling moves from pangti to pangti as before.
  const follow = (row) => {
    if (Date.now() < drawingUntil) holdAt(row);
  };

  return { show, follow, stop };
};

module.exports = { createVerseScroller, centredTop, SETTLE_MS };
