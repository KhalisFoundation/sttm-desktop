// Akhand Paath view (every pangti of the Shabad or Bani in one list): moving to the next pangti.
//
// One scroll per pangti, to one place that keeps two pangtis on screen, so the sangat can read
// ahead: the pangti being read and the next one, each with its translations and transliteration.
// 1. The pangti being read goes to the middle.
// 2. If the next pangti would run past the bottom, both move up, only as far as it needs.
// 3. If the two do not fit together (large text, long pangtis), the pangti being read stops at
//    the top and as much of the next one shows as there is room for.
//
// Before this, two scrolls ran for every pangti: the list scrolled the whole pangti into view,
// and 100 ms later the slide centred only the Gurbani line. With translations on, that second
// scroll could push the translations off the bottom, and it kept the previous pangti on screen
// rather than the next one.

// Room kept above the pangti being read when it is at the top (px).
const TOP_MARGIN = 8;

// The scroll position for a pangti block, kept inside what the box can scroll.
// nextHeight is the height of the pangti after it (0 at the end of the list).
const stepTop = ({ blockTop, blockHeight, nextHeight = 0, boxHeight, scrollTop, maxTop }) => {
  const middle = (boxHeight - blockHeight) / 2;
  const bothFit = boxHeight - blockHeight - nextHeight;
  const offset = Math.max(TOP_MARGIN, Math.min(middle, bothFit));
  return Math.max(0, Math.min(maxTop, Math.round(scrollTop + blockTop - offset)));
};

// The element that scrolls the list: the nearest one above the pangti with more content than
// height, else the page itself.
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

// Scroll the list so this pangti block (the row with its translations) is in place, with the
// next pangti block under it.
const stepToVerse = (block) => {
  if (!block || !block.isConnected) return;
  const page = document.scrollingElement || document.documentElement;
  const box = scrollBox(block);
  const isPage = box === page;
  const rect = block.getBoundingClientRect();
  const next = block.nextElementSibling;
  const nextHeight = next && next.dataset.verseid ? next.getBoundingClientRect().height : 0;
  const boxTop = isPage ? 0 : box.getBoundingClientRect().top;
  const boxHeight = isPage ? window.innerHeight : box.clientHeight;
  const to = stepTop({
    blockTop: rect.top - boxTop,
    blockHeight: rect.height,
    nextHeight,
    boxHeight,
    scrollTop: box.scrollTop,
    maxTop: Math.max(0, box.scrollHeight - boxHeight),
  });
  if (Math.abs(to - box.scrollTop) > 1) box.scrollTo({ top: to, behavior: 'smooth' });
};

module.exports = { stepTop, stepToVerse, TOP_MARGIN };
