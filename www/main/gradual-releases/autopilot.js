import { fetchConfig, testCountryHeaders } from './config';
import { AUTOPILOT_USERS_API } from '../common/constants/api-urls';
import { levelFor, waitlistUrlFor } from '../addons/voice-follow/access';
import {
  detailsOf,
  requestState,
  editRequest,
  createSender,
} from '../addons/voice-follow/accessRequest';
import { bundledPack } from '../addons/voice-follow/engine/speech-model';
import { startLogUpload } from './autopilot-logs';

const remote = require('@electron/remote');

const { store } = remote.require('./app');

const STORE_KEY = 'autopilotAccess';
const REQUEST_KEY = 'autopilotRequest';
const RECHECK_MS = 6 * 60 * 60 * 1000;
const REQUEST_TIMEOUT = 10000;

const inTest = () => process.env.NODE_ENV === 'development';

// In development, STTM_TEST_AUTOPILOT=open|signIn|waitlist|details|approval npm start shows that level
// without the server, and sends nothing to it; STTM_TEST_AUTOPILOT_APPROVED=1 shows a request as
// approved.
const testAnswer = () =>
  inTest() && process.env.STTM_TEST_AUTOPILOT
    ? { autopilot: { [process.env.STTM_TEST_AUTOPILOT]: ['*'] } }
    : null;

let state = null; // the easy-peasy store of the main window
let last = null; // the server's last answer

const showRequest = () => {
  if (!state) return;
  const shown = requestState(store.get(REQUEST_KEY));
  if (inTest() && process.env.STTM_TEST_AUTOPILOT_APPROVED) shown.approved = shown.filled;
  state.getActions().app.setAutopilotRequest(shown);
};

const put = async (id, body) => {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT);
  try {
    const response = await fetch(`${AUTOPILOT_USERS_API}/${encodeURIComponent(id)}`, {
      method: 'PUT',
      signal: controller.signal,
      cache: 'no-store',
      headers: { 'content-type': 'application/json', ...testCountryHeaders() },
      body: JSON.stringify(body),
    });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    return await response.json();
  } finally {
    clearTimeout(timer);
  }
};

const send = createSender({
  read: () => store.get(REQUEST_KEY),
  write: (saved) => store.set(REQUEST_KEY, saved),
  level: () => levelFor(last, process.platform, process.arch),
  version: remote.app.getVersion(),
  put,
  newId: () => window.crypto.randomUUID(),
  onChange: showRequest,
});

// Save the details in our database (accessRequest.js); the reply says if this computer is approved.
const sendRequest = async () => {
  if (!testAnswer()) await send();
};

/**
 * Keep the details the sevadaar gave or edited (already checked by accessRequest.js) and send them.
 *
 * @param {{sevadaar: string, gurdwara: string, email: string, phone: string}} details
 */
export const saveAutopilotRequest = (details) => {
  const saved = store.get(REQUEST_KEY);
  store.set(
    REQUEST_KEY,
    requestState(saved).filled
      ? editRequest(saved, details)
      : { ...details, id: window.crypto.randomUUID(), filledAt: Date.now() },
  );
  showRequest();
  return sendRequest();
};

/** The details as saved on this computer, for the edit form: { sevadaar, gurdwara, email, phone }. */
export const savedAutopilotDetails = () => detailsOf(store.get(REQUEST_KEY));

/** Ask now whether the request was approved ("Check again" on the Autopilot tab). */
export const checkAutopilotRequest = () => sendRequest();

/**
 * Set who can use Khalis Autopilot on this computer (voice-follow/access.js). The last answer is kept,
 * so a Gurdwara Sahib without internet that day keeps what it had. With no answer yet, the first launch
 * waits for one (up to the request's timeout), so Autopilot does not open and then close again where it
 * is on request. No answer at all: it opens, once the details are given.
 *
 * @param {object} globalState The easy-peasy store of the main window
 */
export const loadAutopilotAccess = async (globalState) => {
  state = globalState;
  const apply = (answer) => {
    last = answer;
    globalState.getActions().app.setAutopilotAccess({
      level: levelFor(answer, process.platform, process.arch),
      waitlistUrl: waitlistUrlFor(answer),
    });
  };
  showRequest();

  const test = testAnswer();
  if (test) {
    apply(test);
    return;
  }

  // A build without the speech model (Linux, for now) has nothing to listen with: the tab stays hidden.
  if (!bundledPack()) return;

  const saved = store.get(STORE_KEY);
  if (saved) apply(saved);
  const ask = async (fresh) => {
    const config = await fetchConfig({ fresh }).catch(() => null);
    if (config) {
      const answer = {
        country: config.country || null,
        region: config.region || null,
        autopilot: config.autopilot || null,
      };
      store.set(STORE_KEY, answer);
      apply(answer);
    } else if (!last) {
      apply(null);
    }
    await sendRequest();
    startLogUpload({ store, requestKey: REQUEST_KEY });
  };
  await ask(false);
  // A Gurdwara Sahib computer can stay on for weeks: ask again now and then, so `disabled`, a changed
  // list or an approval reaches it without a relaunch.
  setInterval(() => ask(true), RECHECK_MS);
};
