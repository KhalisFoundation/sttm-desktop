// What the Bani Overlay shows and how, once the settings nobody has touched are filled in.
// Shared by the overlay page (www/obs/index.html) and the Bani Overlay window, so the window's
// switches and sizes always show what the page does.
(function setup(root) {
  const sideOrFull = (layout) => ['split', 'vertical', 'vertical-left'].includes(layout);
  const topOrBottom = (layout) => ['top', 'bottom'].includes(layout);

  // Vishraam colors that can be read on a dark or on a light background.
  const isLight = (hex) => {
    const digits = (hex || '#000').slice(1);
    const full = digits.length < 6 ? digits.replace(/./g, '$&$&') : digits;
    const [r, g, b] = [0, 2, 4].map((at) => parseInt(full.slice(at, at + 2), 16));
    return r * 0.299 + g * 0.587 + b * 0.114 > 140;
  };

  // A setting that was never changed is null: it follows the layout, or the translation's look.
  const FILL = {
    showTranslation: () => true,
    showPunjabi: ({ layout }) => sideOrFull(layout),
    showTransliterationLine: ({ layout, showTransliteration }) =>
      sideOrFull(layout) || (topOrBottom(layout) && !!showTransliteration),
    punjabiColor: ({ textColor }) => textColor,
    punjabiFont: () => 'Noto Sans',
    punjabiSize: ({ textSize }) => textSize,
    transliterationColor: ({ textColor }) => textColor,
    transliterationFont: ({ textFont }) => textFont,
    transliterationSize: ({ textSize }) => textSize,
    boxWidth: ({ layout }) => (layout === 'classic' ? 90 : 50),
    lineGap: () => 0,
    sideSpace: () => 5,
    logoSize: () => 12,
    vishraamColor: ({ bgColor }) => (isLight(bgColor) ? '#d20b0b' : '#ff5e5e'),
    yamkiColor: ({ bgColor }) => (isLight(bgColor) ? '#9a6914' : '#ffc500'),
  };

  const overlayValue = (name, prefs) => {
    const value = prefs[name];
    if (value !== null && value !== undefined) return value;
    return FILL[name] ? FILL[name](prefs) : value;
  };

  if (typeof module === 'object' && module.exports) module.exports = { overlayValue };
  else root.overlayValue = overlayValue; // eslint-disable-line no-param-reassign
})(this);
