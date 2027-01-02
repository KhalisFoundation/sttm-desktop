// Khalis Autopilot's build settings. This release has no recording: nothing Autopilot hears is saved as
// a session or uploaded. SHADOW_BUILD stays on because it selects the start/stop path that Autopilot
// was tested with; without the recorder there is never a hidden run.
const SHADOW_BUILD = true;
// The room counts as sounding above this loudness (RMS).
const SHADOW_SOUND_LEVEL = 0.006;
// Loading the speech model ahead of Start waits while the computer is this busy.
const SHADOW_CPU_PAUSE = 0.9;
const SHADOW_CPU_RESUME = 0.6;
// The Khalis Autopilot release this build carries.
const VF_FEATURE_VERSION = '10.3.7';

module.exports = {
  SHADOW_BUILD,
  VF_FEATURE_VERSION,
  SHADOW_SOUND_LEVEL,
  SHADOW_CPU_PAUSE,
  SHADOW_CPU_RESUME,
};
