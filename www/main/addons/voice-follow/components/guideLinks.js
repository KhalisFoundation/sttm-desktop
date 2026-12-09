// Help links for the Voice Autopilot panel: the setup guide (a PDF shipped inside the app, so it opens
// with no internet at the Gurdwara Sahib) and the testers' WhatsApp group.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { pathToFileURL } = require('url');

const WHATSAPP_URL = 'https://chat.whatsapp.com/BiAFUXGQk67KMbrVkNVGWn';
const GUIDE_FILE = 'voice-autopilot-guide.pdf';
// Online copy of the same guide, opened only when the shipped PDF cannot be opened.
const GUIDE_URL =
  'https://drive.google.com/file/d/12CqWkjoGM37xLA3AizYyD0UH9znLsbOW/view?usp=sharing';

// The compiled panel lives in www/js/addons/voice-follow/components; the guide in www/assets/docs.
// In an installed app the guide is unpacked next to app.asar (see asarUnpack in package.json),
// because the system PDF viewer cannot open a file inside the archive.
const shippedPath = (fromDir) =>
  path.join(fromDir, '..', '..', '..', '..', 'assets', 'docs', GUIDE_FILE);

const guidePath = (fromDir) =>
  shippedPath(fromDir).replace(/app\.asar(?=[\\/])/, 'app.asar.unpacked');

// Opens the guide and returns what was opened. Order: the unpacked PDF; if a build did not unpack
// it, a copy placed in the Downloads folder (Electron can read the file inside app.asar, the
// system PDF viewer cannot); if neither opens, the online copy.
const openGuide = async (shell, fromDir, downloadsDir = path.join(os.homedir(), 'Downloads')) => {
  try {
    let target = guidePath(fromDir);
    if (!fs.existsSync(target)) {
      target = path.join(downloadsDir, GUIDE_FILE);
      fs.copyFileSync(shippedPath(fromDir), target);
    }
    const error = await shell.openPath(target);
    if (!error) return target;
  } catch (e) {
    // fall through to the online copy
  }
  await shell.openExternal(GUIDE_URL);
  return GUIDE_URL;
};

// The Sound Guide is this page of the guide (mixer, audio box, cables to buy).
const SOUND_GUIDE_PAGE = 4;

// Opens the guide at one page, in a window of the app: the system PDF viewer cannot be told which
// page to show. openWindow(url) makes that window and may throw; then the whole guide opens the
// usual way (openGuide), at its first page.
const openGuideAt = async (page, openWindow, shell, fromDir, downloadsDir) => {
  try {
    const target = guidePath(fromDir);
    if (fs.existsSync(target)) {
      const url = `${pathToFileURL(target).href}#page=${page}`;
      await openWindow(url);
      return url;
    }
  } catch (e) {
    // fall through to the system viewer
  }
  return openGuide(shell, fromDir, downloadsDir);
};

module.exports = {
  WHATSAPP_URL,
  GUIDE_FILE,
  GUIDE_URL,
  SOUND_GUIDE_PAGE,
  guidePath,
  openGuide,
  openGuideAt,
};
