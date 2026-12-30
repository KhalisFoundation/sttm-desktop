// "Open and start by itself" (Voice Autopilot settings, Advanced): Autopilot starts once after the app
// opens, with nobody at the computer. This says when; VoiceFollow.jsx asks it every AUTO_START_CHECK_MS.
const AUTO_START_CHECK_MS = 2000;
// Right after the computer starts, a USB mixer can take a while to appear. Starting without it would
// listen through another microphone for the whole program.
const MIC_WAIT_MS = 60 * 1000;
const RETRY_MS = 10 * 1000;
const MAX_STARTS = 10;

const createAutoStart = (openedAt) => {
  let starts = 0;
  let startedAt = 0;
  // on:        the setting, and nothing else that keeps Autopilot off
  // presses:   Start and Stop so far, these starts included; any other one is a sevadaar's
  // listening: a started run hears the microphone; failed: it ended in an error
  // micHere:   the chosen microphone is connected; phone: that is a phone, which has no stand-in
  return ({ now, on, presses, listening, failed, micHere, phone }) => {
    if (!on || presses !== starts || (starts && listening)) return 'done';
    if (!starts) {
      if (!micHere && (phone || now - openedAt < MIC_WAIT_MS)) return 'wait';
    } else {
      if (!failed || now - startedAt < RETRY_MS) return 'wait';
      if (starts >= MAX_STARTS) return 'done';
    }
    starts += 1;
    startedAt = now;
    return 'start';
  };
};

module.exports = { createAutoStart, AUTO_START_CHECK_MS, MIC_WAIT_MS, RETRY_MS, MAX_STARTS };
