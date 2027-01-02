// Input kinds by name, apart from the components so plain modules (and tests) can use them.

// What kind of input this is, from its name. Only the mixer (best) or the computer's own mic is
// what we want; webcams, phones, Bluetooth headsets and virtual/streaming inputs are usually
// picked by accident, so the card warns about them.
const MIC_PATTERNS = [
  // Phone-as-webcam apps (DroidCam, EpocCam) first, so they read as a phone, not a webcam.
  [
    'phone',
    /iphone|ipad|android|galaxy|pixel|\bphone\b|smartphone|\bmobile\b|droid ?cam|epoc ?cam|wo ?mic|ivcam/i,
  ],
  ['webcam', /webcam|camera|cam\b|c9[0-9]{2}|brio|facetime|kiyo|elgato facecam/i],
  [
    'bluetooth',
    /airpods|bluetooth|hands-?free|buds|headset|headphone|earphone|bose|beats|jabra|soundcore|wh-?1000|\bhfp\b/i,
  ],
  [
    'virtual',
    /virtual|iriun|\bndi\b|zoom ?audio|\bteams\b|blackhole|loopback|soundflower|vb-?audio|voicemeeter|splashtop|\bobs\b|stereo mix|cable output|discord|\bcamo\b|nvidia broadcast|rtx voice|webex|krisp|xsplit|streamlabs|steam streaming|sonar|nahimic|what ?u ?hear|wave ?out/i,
  ],
  ['mixer', /line ?in/i], // a cable into the PC's line-in jack
  ['laptop', /built-?in|internal|macbook|microphone array|realtek/i],
  [
    'mixer',
    /mixer|usb audio|codec|interface|line ?in|focusrite|scarlett|behringer|yamaha|zoom h|tascam|presonus|mackie|rode|xlr|soundcraft|allen|m-?audio|motu|steinberg|audient|umc|xenyx/i,
  ],
];
const micKind = (label) => {
  const hit = MIC_PATTERNS.find(([, re]) => re.test(label || ''));
  return hit ? hit[0] : 'other';
};
const MIC_WARN = {
  webcam: 'This looks like a webcam mic.',
  phone: 'This looks like a phone mic.',
  bluetooth: 'This looks like Bluetooth earphones or a headset.',
  virtual: 'This looks like a virtual or streaming input, not a microphone.',
};

module.exports = { MIC_PATTERNS, micKind, MIC_WARN };
