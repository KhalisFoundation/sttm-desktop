// Help links for the Voice Autopilot panel: the setup guide (a PDF shipped inside the app, so it opens
// with no internet at the Gurdwara Sahib) and the testers' WhatsApp group and Slack.
const path = require('path');

const WHATSAPP_URL = 'https://chat.whatsapp.com/BiAFUXGQk67KMbrVkNVGWn';
const SLACK_URL = 'https://join.slack.com/shareDM/zt-4j3cx10g6-PK~Yu4pq~KpMnBBH06drmA';
const GUIDE_FILE = 'voice-autopilot-guide.pdf';

// The compiled panel lives in www/js/addons/voice-follow/components; the guide in www/assets/docs.
// In an installed app the guide is unpacked next to app.asar (see asarUnpack in package.json),
// because the system PDF viewer cannot open a file inside the archive.
const guidePath = (fromDir) =>
  path
    .join(fromDir, '..', '..', '..', '..', 'assets', 'docs', GUIDE_FILE)
    .replace(/app\.asar(?=[\\/])/, 'app.asar.unpacked');

module.exports = { WHATSAPP_URL, SLACK_URL, GUIDE_FILE, guidePath };
