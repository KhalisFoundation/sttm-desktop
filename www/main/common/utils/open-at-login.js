// "Open and start by itself" (Voice Autopilot settings, Advanced): whether the computer opens this app
// when someone logs in. Only that switch calls it, so a computer where it was never used is not touched.
// Returns true when the system now does as asked.
const setOpenAtLogin = (app, platform, on) => {
  // Not packaged (development): the system would open Electron itself, not STTM.
  if (!app.isPackaged || !['darwin', 'win32'].includes(platform)) return !on;
  app.setLoginItemSettings({ openAtLogin: on });
  return app.getLoginItemSettings().openAtLogin === on;
};

module.exports = { setOpenAtLogin };
