// Is Paath being read or sung as kirtan? (No app state; unit-tested in paathVoice.test.js.) The next
// pangti speed is for a reader, who goes straight on. A ragi singing Sri Rehras Sahib holds a pangti and
// sings it again, so there the next one waits until it is started (follower2 setPaathSung).
// Told by the speech-or-singing classifier's windows, about 2 s each: { t, sung, voice, tabla }.
// Kirtan is a sung sound with tabla. The sung sound alone is not enough: sangat reading together in a
// melody, or a noisy room, sounds the same to the classifier, but has little or no tabla in it.
const HEARD = 8; // of this many windows with a voice or an instrument in them (about 16 s)...
const SUNG_MIN = 7; // ...this many are sung: it sounds like kirtan
const READ_MAX = 2; // ...at most this many are sung: it is read again
const TABLA_N = 30; // the tabla score, averaged over this many windows (about a minute: it rests at times)
const TABLA_ON = 0.1; // kirtan averages 0.15 to 0.23, Paath read together under 0.07
const TABLA_OFF = 0.03;
const GAP_MS = 60000; // nothing for this long (Autopilot was stopped): start again, as read

const createPaathVoice = () => {
  let heard = [];
  let tabla = [];
  let last = null;
  let sung = false;
  let drum = false;
  let fresh = HEARD; // windows heard since a Bani was opened
  let since = 0; // all windows since then, pauses too
  return {
    // A Bani is opened. What was heard before it (kirtan, or this Bani already being sung) holds only
    // until HEARD windows of the Bani itself are heard; then those alone say if it is sung.
    opened() {
      fresh = 0;
      since = 0;
    },
    // One more window. Returns true while the Paath is sung as kirtan.
    hear(w) {
      if (last != null && w.t - last > GAP_MS) {
        heard = [];
        tabla = [];
        sung = false;
        drum = false;
      }
      last = w.t;
      since += 1;
      tabla = [...tabla, w.tabla || 0].slice(-TABLA_N);
      // A pause says nothing about the voice.
      if (w.sung || w.voice) {
        heard = [...heard, !!w.sung].slice(-HEARD);
        fresh += 1;
        if (fresh === HEARD) {
          tabla = tabla.slice(-since);
          drum = false;
        }
        if (heard.length === HEARD) {
          const n = heard.filter(Boolean).length;
          if (n >= SUNG_MIN) sung = true;
          else if (n <= READ_MAX || fresh === HEARD) sung = false;
        }
      }
      // (Few windows yet: averaged as if HEARD of them, so one loud beat is not kirtan.)
      const mean = tabla.reduce((a, b) => a + b, 0) / Math.max(tabla.length, HEARD);
      drum = mean >= (drum ? TABLA_OFF : TABLA_ON);
      return sung && drum;
    },
  };
};

module.exports = { createPaathVoice };
