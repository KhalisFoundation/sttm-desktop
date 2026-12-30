// Is Paath being read or sung as kirtan? (No app state; unit-tested in paathVoice.test.js.) The next
// pangti speed is for a reader, who goes straight on. A ragi singing Sri Rehras Sahib holds a pangti and
// sings it again, so there the next one waits until it is started (follower2 setPaathSung).
// Told by the speech-or-singing classifier's windows, about 2 s each: { t, sung, voice }.
const HEARD = 8; // of this many windows with a voice or an instrument in them (about 16 s)...
const SUNG_MIN = 7; // ...this many are sung: it is kirtan
const READ_MAX = 2; // ...at most this many are sung: it is read again
const GAP_MS = 60000; // nothing for this long (Autopilot was stopped): start again, as read

const createPaathVoice = () => {
  let heard = [];
  let last = null;
  let sung = false;
  let fresh = HEARD; // windows heard since a Bani was opened
  return {
    // A Bani is opened. What was heard before it (kirtan, or this Bani already being sung) holds only
    // until HEARD windows of the Bani itself are heard; then those alone say if it is sung.
    opened() {
      fresh = 0;
    },
    // One more window. Returns true while the Paath is sung.
    hear(w) {
      if (last != null && w.t - last > GAP_MS) {
        heard = [];
        sung = false;
      }
      last = w.t;
      // A pause says nothing either way.
      if (!w.sung && !w.voice) return sung;
      heard = [...heard, !!w.sung].slice(-HEARD);
      fresh += 1;
      if (heard.length === HEARD) {
        const n = heard.filter(Boolean).length;
        if (n >= SUNG_MIN) sung = true;
        else if (n <= READ_MAX || fresh === HEARD) sung = false;
      }
      return sung;
    },
  };
};

module.exports = { createPaathVoice };
