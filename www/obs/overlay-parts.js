// What the Bani Overlay shows and how, once the settings nobody has touched are filled in.
// Shared by the overlay page (www/obs/index.html) and the Bani Overlay window, so the window's
// switches and sizes always show what the page does.
(function setup(root) {
  const sideOrFull = (layout) => ['split', 'vertical', 'vertical-left'].includes(layout);
  const topOrBottom = (layout) => ['top', 'bottom'].includes(layout);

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
  };

  const overlayValue = (name, prefs) => {
    const value = prefs[name];
    if (value !== null && value !== undefined) return value;
    return FILL[name] ? FILL[name](prefs) : value;
  };

  if (typeof module === 'object' && module.exports) module.exports = { overlayValue };
  else root.overlayValue = overlayValue; // eslint-disable-line no-param-reassign
})(this);
