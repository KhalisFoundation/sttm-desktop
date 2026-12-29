// How the web pages (Bani Overlay, Fullscreen, Teleprompter) write a pangti: with its spaces or as
// Larivaar, with every other word lighter (Larivaar Assist) and with its vishraams colored. Each
// word is written whole and exactly as the database gives it, and a line may only turn between two.
(function setup(root) {
  const escape = (text) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

  // The pangti's vishraams from the source chosen in Settings: word number -> v (main) or y (yamki).
  const vishraamsOf = (visraam, source) => {
    const marks = {};
    try {
      const all = typeof visraam === 'string' ? JSON.parse(visraam) : visraam;
      const chosen = all && all[source || 'sttm2'];
      if (Array.isArray(chosen)) {
        chosen.forEach(({ p, t }) => {
          marks[p] = t;
        });
      }
    } catch (e) {
      // No vishraams that can be read: the pangti is shown without them.
    }
    return marks;
  };

  const pangtiHtml = (text, { larivaar, assist, vishraam, visraam, source } = {}) => {
    const marks = vishraam ? vishraamsOf(visraam, source) : {};
    return text
      .split(' ')
      .map((word, index) => {
        const light = larivaar && assist && index % 2 === 1;
        const mark = ['v', 'y'].includes(marks[index]) ? ` vishraam-${marks[index]}` : '';
        return `<span class="${light ? 'light' : 'normal'}-word${mark}">${escape(word)}</span>`;
      })
      .join(larivaar ? '<wbr>' : ' ');
  };

  if (typeof module === 'object' && module.exports) module.exports = { pangtiHtml };
  else root.pangtiHtml = pangtiHtml; // eslint-disable-line no-param-reassign
})(this);
