import { fetchConfig } from './config';
import { levelFor, waitlistUrlFor } from '../addons/voice-follow/access';
import { bundledPack } from '../addons/voice-follow/engine/speech-model';

const remote = require('@electron/remote');

const { store } = remote.require('./app');

const STORE_KEY = 'autopilotAccess';
const RECHECK_MS = 6 * 60 * 60 * 1000;

// In development, STTM_TEST_AUTOPILOT=open|signIn|waitlist npm start shows that level without the server.
const testAnswer = () =>
  process.env.NODE_ENV === 'development' && process.env.STTM_TEST_AUTOPILOT
    ? { autopilot: { [process.env.STTM_TEST_AUTOPILOT]: ['*'] } }
    : null;

/**
 * Set who can use Voice Autopilot on this computer (voice-follow/access.js). The last answer is kept,
 * so a Gurdwara Sahib without internet that day keeps what it had.
 *
 * @param {object} globalState The easy-peasy store of the main window
 */
export const loadAutopilotAccess = async (globalState) => {
  const apply = (answer) =>
    globalState.getActions().app.setAutopilotAccess({
      level: levelFor(answer, process.platform, process.arch),
      waitlistUrl: waitlistUrlFor(answer),
    });

  const test = testAnswer();
  if (test) {
    apply(test);
    return;
  }

  // A build without the speech model (Linux, for now) has nothing to listen with: the tab stays hidden.
  if (!bundledPack()) return;

  apply(store.get(STORE_KEY));
  const ask = async (fresh) => {
    const config = await fetchConfig({ fresh }).catch(() => null);
    if (!config) return;
    const answer = {
      country: config.country || null,
      region: config.region || null,
      autopilot: config.autopilot || null,
    };
    store.set(STORE_KEY, answer);
    apply(answer);
  };
  await ask(false);
  // A Gurdwara Sahib computer can stay on for weeks: ask again now and then, so `disabled` or a changed
  // list reaches it without a relaunch.
  setInterval(() => ask(true), RECHECK_MS);
};
