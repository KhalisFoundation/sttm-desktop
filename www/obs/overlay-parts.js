// What the Bani Overlay uses for a setting nobody has changed yet (saved as null).
// Shared by the overlay page (www/obs/index.html) and the Bani Overlay window, so the
// window's switches, colours and sizes always show what the page does.
(function setup(root) {
  // The layouts that show the Punjabi translation and transliteration until somebody uses
  // their switches. The others only show them once they are switched on.
  const showsAllLines = ({ layout }) => ['split', 'vertical', 'vertical-left'].includes(layout);

  // Untouched, those two share the translation's look.
  const FOLLOWS = {
    punjabiFont: () => 'Noto Sans',
    punjabiColor: ({ textColor }) => textColor,
    punjabiSize: ({ textSize }) => textSize,
    transliterationFont: ({ textFont }) => textFont,
    transliterationColor: ({ textColor }) => textColor,
    transliterationSize: ({ textSize }) => textSize,
    showTranslation: () => true,
    showPunjabi: showsAllLines,
    showTransliterationLine: showsAllLines,
  };

  const overlayValue = (name, prefs) => {
    const value = prefs[name];
    if (value !== null && value !== undefined) return value;
    return FOLLOWS[name] ? FOLLOWS[name](prefs) : value;
  };

  if (typeof module === 'object' && module.exports) module.exports = { overlayValue };
  else root.overlayValue = overlayValue; // eslint-disable-line no-param-reassign
})(this);
