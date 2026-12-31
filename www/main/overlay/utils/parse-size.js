// A size typed in the Bani Overlay window: kept between the setting's min and max, with at
// most two decimals. Null when what was typed is not a number (empty, "-", "3.2.1"…).
const parseSize = (text, { min, max }) => {
  const typed = String(text).trim().replace(',', '.');
  const value = Number(typed);
  if (typed === '' || !Number.isFinite(value)) return null;
  return Math.round(Math.min(max, Math.max(min, value)) * 100) / 100;
};

module.exports = { parseSize };
