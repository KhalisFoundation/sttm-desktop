// Akhand Paath view (every pangti of the Shabad or Bani in one list): moving to the next pangti.
//
// One scroll per pangti, to one place: the whole pangti (Gurbani with every translation and
// transliteration under it) in the middle of the screen. If the pangti with its translations is
// taller than the screen, its top is put at the top instead, so the Gurbani line is never cut off.
//
// Before this, two scrolls ran for every pangti: the list scrolled the whole pangti into view,
// and 100 ms later the slide centred only the Gurbani line. With translations on, that second
// scroll pushed the translations off the bottom and brought the previous pangti back in at the
// top: the screen scrolled and then re-centred at every pangti.

// Room kept above a pangti that is too tall to centre (px).
const TOP_MARGIN = 8;

// The scroll position for a pangti block, kept inside what the box can scroll.
const stepTop = ({ blockTop, blockHeight, boxHeight, scrollTop, maxTop }) => {
  const fits = blockHeight <= boxHeight;
  const offset = fits ? (boxHeight - blockHeight) / 2 : TOP_MARGIN;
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

// Scroll the list so this pangti block (the row with its translations) is in place.
const stepToVerse = (block) => {
  if (!block || !block.isConnected) return;
  const page = document.scrollingElement || document.documentElement;
  const box = scrollBox(block);
  const isPage = box === page;
  const rect = block.getBoundingClientRect();
  const boxTop = isPage ? 0 : box.getBoundingClientRect().top;
  const boxHeight = isPage ? window.innerHeight : box.clientHeight;
  const to = stepTop({
    blockTop: rect.top - boxTop,
    blockHeight: rect.height,
    boxHeight,
    scrollTop: box.scrollTop,
    maxTop: Math.max(0, box.scrollHeight - boxHeight),
  });
  if (Math.abs(to - box.scrollTop) > 1) box.scrollTo({ top: to, behavior: 'smooth' });
};

module.exports = { stepTop, stepToVerse, TOP_MARGIN };
