// Who can use Khalis Autopilot, by place. It is open everywhere, unless the server says otherwise (the
// "autopilot" part of /config/desktop), so a place can be made on-request, or everything switched off,
// without an app update. Open still asks once, before the first use on a computer, who is using it (the
// details form, accessRequest.js); once given, never again:
//
//   "country": "US", "region": "US-CA",      <- where this computer is (region is optional)
//   "autopilot": {
//     "disabled": false,                     <- true switches Autopilot off everywhere
//     "approval": ["IN"],                    <- on request: say who you are, then wait until we approve
//     "details": ["GB"],                     <- the same as open: works once the details are given
//     "signIn": ["AU"],                      <- works after signing in once
//     "waitlist": ["IN-PB"],                 <- sign in, then join the waitlist
//     "waitlistUrl": "https://...",
//     "open": ["IN-DL"]                      <- open, inside a country listed above
//   }
//
// A region ("IN-PB") counts before its country ("IN"), and a country before "*" (everywhere else).
// Listed twice at the same step, the stricter one counts. Not listed at all, or no answer: open.
const LEVELS = ['approval', 'waitlist', 'signIn', 'details', 'open']; // strictest first

// The speech engine (onnxruntime) has no build for an Intel Mac or 32-bit Windows.
const runsHere = (platform, arch) =>
  !(platform === 'darwin' && arch !== 'arm64') && !(platform === 'win32' && arch === 'ia32');

const upper = (code) => (typeof code === 'string' ? code.trim().toUpperCase() : '');

// 'off' | 'open' | 'details' | 'signIn' | 'waitlist' | 'approval' for the server's answer.
const levelFor = (answer, platform, arch) => {
  const { region, country, autopilot } = answer || {};
  const rules = autopilot || {};
  if (rules.disabled || !runsHere(platform, arch)) return 'off';
  const lists = (level) => (Array.isArray(rules[level]) ? rules[level].map(upper) : []);
  const places = [upper(region), upper(country), '*'].filter(Boolean);
  const place = places.find((p) => LEVELS.some((level) => lists(level).includes(p)));
  return place ? LEVELS.find((level) => lists(level).includes(place)) : 'open';
};

// Where giving the details is all it takes: the start screen opens after the form (the sevadaar starts
// Autopilot there; it never starts by itself).
const opensWithDetails = (level) => level === 'open' || level === 'details';

// What to show now: 'off' | 'open' | 'signIn' (ask to sign in) | 'waitlist' (signed in, not open here yet)
// | 'details' (ask who they are) | 'pending' (details given, waiting for our approval).
// Khalis Autopilot runs only on 'open', so nothing listens or loads before the details are given.
// `request` is what this computer has given so far: { filled, approved }.
const accessFor = (level, signedIn, request) => {
  if (level === 'off') return 'off';
  if (opensWithDetails(level) || level === 'approval') {
    if (!request || !request.filled) return 'details';
    return level !== 'approval' || request.approved ? 'open' : 'pending';
  }
  if (!signedIn) return 'signIn';
  return level === 'signIn' ? 'open' : 'waitlist';
};

// What the Autopilot tab shows: 'welcome' (the one-time welcome, "I understand"), 'gate' (the details
// form, waiting for approval, sign in or the waitlist) or 'autopilot'. The welcome comes first, before
// the details are asked. Where signing in or a waitlist comes first, it waits until Autopilot is open.
const screenFor = (access, welcomed) => {
  const welcomeFirst = access === 'open' || access === 'details' || access === 'pending';
  if (!welcomed && welcomeFirst) return 'welcome';
  return access === 'open' ? 'autopilot' : 'gate';
};

// Only an https address is ever taken from the server's answer.
const waitlistUrlFor = (answer) => {
  const url = answer && answer.autopilot && answer.autopilot.waitlistUrl;
  return typeof url === 'string' && /^https:\/\//i.test(url) ? url : '';
};

module.exports = {
  levelFor,
  accessFor,
  screenFor,
  opensWithDetails,
  waitlistUrlFor,
  runsHere,
};
