// Who can use Voice Autopilot, by place. The server decides (the "autopilot" part of /config/desktop),
// so a place can be opened, or everything switched off, without an app update:
//
//   "country": "US", "region": "US-CA",      <- where this computer is (region is optional)
//   "autopilot": {
//     "disabled": false,                     <- true switches Autopilot off everywhere
//     "open": ["US"],                        <- works straight away, no sign-in
//     "signIn": ["*"],                       <- works after signing in once
//     "waitlist": ["IN-PB"],                 <- sign in, then join the waitlist
//     "waitlistUrl": "https://..."
//   }
//
// A region ("IN-PB") counts before its country ("IN"), and a country before "*" (everywhere else).
// Listed twice at the same step, the stricter one counts. Not listed at all: the tab is not shown.
const LEVELS = ['waitlist', 'signIn', 'open']; // strictest first

// The speech engine (onnxruntime) has no build for an Intel Mac or 32-bit Windows.
const runsHere = (platform, arch) =>
  !(platform === 'darwin' && arch !== 'arm64') && !(platform === 'win32' && arch === 'ia32');

const upper = (code) => (typeof code === 'string' ? code.trim().toUpperCase() : '');

// 'off' | 'open' | 'signIn' | 'waitlist' for the server's answer.
const levelFor = (answer, platform, arch) => {
  const rules = answer && answer.autopilot;
  if (!rules || rules.disabled || !runsHere(platform, arch)) return 'off';
  const lists = (level) => (Array.isArray(rules[level]) ? rules[level].map(upper) : []);
  const places = [upper(answer.region), upper(answer.country), '*'].filter(Boolean);
  const place = places.find((p) => LEVELS.some((level) => lists(level).includes(p)));
  return place ? LEVELS.find((level) => lists(level).includes(place)) : 'off';
};

// What to show now: 'off' | 'open' | 'signIn' (ask to sign in) | 'waitlist' (signed in, not open here yet).
const accessFor = (level, signedIn) => {
  if (level === 'open' || level === 'off') return level;
  if (!signedIn) return 'signIn';
  return level === 'signIn' ? 'open' : 'waitlist';
};

// Only a web page is ever opened from the server's answer.
const waitlistUrlFor = (answer) => {
  const url = answer && answer.autopilot && answer.autopilot.waitlistUrl;
  return typeof url === 'string' && /^https:\/\//i.test(url) ? url : '';
};

module.exports = { levelFor, accessFor, waitlistUrlFor, runsHere };
