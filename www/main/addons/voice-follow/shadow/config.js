// Shadow data collection: the tester build handed to sangat members.
// It hides the Voice-Follow panel and runs Voice-Follow silently ("shadow mode") next to
// the sevadaar, who works by hand. What the sevadaar shows is the human label; what
// Voice-Follow would have shown is scored against it live (bus.js), and the audio and
// both timelines upload to the team's private bucket (uploader.js).
const SHADOW_BUILD = true;
// Opus in WebM at this bit rate is ~14 MB per hour and plenty for speech recognition.
const SHADOW_AUDIO_BPS = 32000;
// MediaRecorder hands over audio this often (ms); each piece is appended at once, so a
// crash or power cut loses at most this much.
const SHADOW_SLICE_MS = 5000;
// A new self-contained audio file this often; each finished one uploads within a minute,
// so a laptop dying mid-service loses at most a few minutes. Nobody has to quit the app.
const SHADOW_SEGMENT_MS = 2 * 60 * 1000;
// Disk safety (storage.js). Audio is uncompressed 16 kHz mono (~115 MB per hour).
const SHADOW_KEEP_BYTES = 8e9; // local recordings kept while Hugging Face does not have them, at most
const SHADOW_MIN_FREE_START_BYTES = 3e9; // no new session below this much free disk
const SHADOW_MIN_FREE_RUN_BYTES = 1.5e9; // a running session stops below this
// Shadow scoring pauses while the computer is this busy (1-minute load per core) and
// resumes below SHADOW_CPU_RESUME, so a Gurdwara laptop never slows down for it.
const SHADOW_CPU_PAUSE = 0.9;
const SHADOW_CPU_RESUME = 0.6;
// Sessions upload straight to Khalis's Azure Blob container with a container SAS that only
// allows create, write and list. The SAS is never committed: after `npm run build`,
// packaging/inject-upload-sas.js replaces the placeholder in the compiled copy of this file
// from the VF_UPLOAD_SAS environment variable (CI sets it from a repository secret).
const UPLOAD_URL = 'https://banidb.blob.core.windows.net/voice-follow-training-data';
const UPLOAD_SAS = '__VF_UPLOAD_SAS__';
// A second copy of every session goes to Hugging Face in the team's recording layout
// (hf.js). The write token is entered on the first-launch card (kept in the app's settings)
// or, if Khalis chooses, injected at build time like the SAS (VF_HF_TOKEN).
// A build made with VF_HF_NAMESPACE uploads to that account instead.
const HF_NAMESPACE = 'khalisfoundation';
const HF_DATASET_TYPE = 'kirtan';
const HF_TOKEN = '__VF_HF_TOKEN__';
// Which Voice-Follow release produced a session. VF_FEATURE_VERSION is bumped with every merged
// Voice-Follow PR (MVP numbering); VF_BUILD_COMMIT is the exact commit, injected after
// `npm run build` by packaging/inject-upload-sas.js (CI: GITHUB_SHA; local: git HEAD).
const VF_FEATURE_VERSION = '10.3.7';
const VF_BUILD_COMMIT = '__VF_BUILD_COMMIT__';

module.exports = {
  SHADOW_BUILD,
  VF_FEATURE_VERSION,
  VF_BUILD_COMMIT,
  SHADOW_AUDIO_BPS,
  SHADOW_SLICE_MS,
  SHADOW_SEGMENT_MS,
  SHADOW_KEEP_BYTES,
  SHADOW_MIN_FREE_START_BYTES,
  SHADOW_MIN_FREE_RUN_BYTES,
  SHADOW_CPU_PAUSE,
  SHADOW_CPU_RESUME,
  UPLOAD_URL,
  UPLOAD_SAS,
  HF_NAMESPACE,
  HF_DATASET_TYPE,
  HF_TOKEN,
};
