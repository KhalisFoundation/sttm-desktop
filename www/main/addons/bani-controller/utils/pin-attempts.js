// Wrong PINs, counted per device. After a few in a row a device is ignored for a while, and
// for longer each time it happens again. Other devices are not affected, so nobody can switch
// off someone else's controller this way.
export const MAX_WRONG_PINS = 5;
const FIRST_PAUSE_MS = 30 * 1000;
const LONGEST_PAUSE_MS = 10 * 60 * 1000;
// A device that has been quiet this long starts again from nothing.
const FORGET_AFTER_MS = 60 * 60 * 1000;

export const createPinAttempts = (now = Date.now) => {
  const devices = new Map();

  const forgetQuietDevices = () => {
    devices.forEach((entry, device) => {
      if (now() - entry.lastSeen > FORGET_AFTER_MS) devices.delete(device);
    });
  };

  return {
    /** Whether this device's PINs are not being looked at right now. */
    isPaused(device) {
      const entry = devices.get(device);
      return !!entry && entry.pausedUntil > now();
    },

    /** Notes a PIN this device sent. Not for a device that is paused. */
    record(device, isPinCorrect) {
      if (isPinCorrect) {
        devices.delete(device);
        return;
      }
      if (devices.size > 1000) forgetQuietDevices();
      const entry = devices.get(device) || { wrong: 0, pauses: 0, pausedUntil: 0 };
      entry.lastSeen = now();
      entry.wrong += 1;
      if (entry.wrong >= MAX_WRONG_PINS) {
        entry.wrong = 0;
        entry.pausedUntil = now() + Math.min(FIRST_PAUSE_MS * 2 ** entry.pauses, LONGEST_PAUSE_MS);
        entry.pauses += 1;
      }
      devices.set(device, entry);
    },
  };
};
