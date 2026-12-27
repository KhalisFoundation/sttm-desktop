// The A/B's models in the main window: which full model the panel runs (the one whose turn it is,
// slots.js), which one listens in the second window (second/), and whether this computer can run
// both. The app always starts on its own Zipformer v1; only then, and only while nothing listens, is
// it changed for the other one. Without the A/B (one model in this install, the streaming model in use,
// a computer too slow for two) v1 runs alone, as in the released app.
const { PACKS, turn, drove, other } = require('./slots');

const BEHIND_KEY = 'vf-ab-behind';
const DAY_MS = 24 * 3600 * 1000;
const BEHIND_MAX = 2; // sessions in a day in which the second model had to stop
const TIMINGS = 3; // the best of these counts: other programs only make a computer look slower
const TIMING_GAP_MS = 1500;
const MEMORY_MIN = 7e9; // two full models and their windows take about 1.3 GB

// The parts of the app it works with, handed in so that tests can stand in for them.
function createAb({ engine, choice, speechModel, second, storage, recording, wait, memory }) {
  let passMs = null; // best time of a 4 s window on a full model, this run of the app
  let state = { on: false, why: 'starting' };
  let work = Promise.resolve();
  let stopped = 0; // how many times it was asked again, so a late answer is not used
  const listeners = new Set();

  const set = (next) => {
    if (next.on === state.on && next.why === state.why && !!next.changing === !!state.changing)
      return;
    state = next;
    listeners.forEach((f) => f(state));
  };
  const behindTimes = () => {
    try {
      const list = JSON.parse(storage().getItem(BEHIND_KEY) || '[]');
      return list.filter((t) => Date.now() - t < DAY_MS);
    } catch (_) {
      return [];
    }
  };
  const oneModel = () => !!process.env.VF_SPEECH_MODEL || !speechModel.bundledPack(PACKS.sidak);
  // Why there is no A/B here, or null. `infer`: the model the panel has loaded.
  const refusal = async (infer) => {
    if (infer.model.stream) return 'light'; // streaming is always Zipformer v1, alone
    if (behindTimes().length >= BEHIND_MAX) return 'behind';
    if (memory() < MEMORY_MIN) return 'slow';
    const fits = () => passMs != null && engine.pace.keepsUp(2 * passMs);
    const timed = engine.pace.describe().selfTestMs;
    if (timed != null) passMs = passMs == null ? timed : Math.min(passMs, timed);
    for (let k = 1; k < TIMINGS && !fits() && !recording(); k += 1) {
      /* eslint-disable no-await-in-loop */
      await wait(TIMING_GAP_MS);
      const ms = await engine.pace.timeModel(infer, 5, 0);
      passMs = passMs == null ? ms : Math.min(passMs, ms);
      /* eslint-enable no-await-in-loop */
    }
    return fits() ? null : 'slow';
  };

  const mainNow = () => (engine.fullPack() === PACKS.sidak ? 'sidak' : 'zipformer');

  async function settle() {
    if (oneModel()) {
      set({ on: false, why: 'one model' }); // nothing is loaded, opened or changed
      return;
    }
    // A recording keeps the models it began with; it is asked again when it ends. Only one that began
    // before the A/B was ready still gets its second model.
    if (recording() && state.why !== 'starting') {
      set({ ...state, changing: false });
      return;
    }
    if (!engine.isLoaded()) return; // the app warms the model when it is quiet, and then this runs again
    const infer = await engine.ready();
    const why = await refusal(infer);
    const want = why ? 'zipformer' : turn();
    if (!infer.model.stream && mainNow() !== want && !recording()) {
      set({ ...state, changing: true });
      await engine.useFull(PACKS[want], { idle: () => !recording() });
    }
    if (!why && (mainNow() === want || recording())) {
      second.open(other(mainNow()));
      set({ on: true, why: null });
    } else {
      second.close();
      set({ on: false, why: why || 'failed' }); // v1 alone (or the model that did load)
    }
  }

  // Look again: the model in use or the computer's speed may have changed.
  function refresh() {
    stopped += 1;
    const mine = stopped;
    work = work
      .then(() => (mine === stopped ? settle() : null))
      .catch((e) => {
        // eslint-disable-next-line no-console
        console.error(`[voice-follow] A/B not ready: ${e.message}`);
        second.close();
        set({ on: false, why: 'failed' });
      });
    return work;
  }

  choice.onChange(refresh); // (a change made by settle() itself finds nothing left to do)

  return {
    refresh,
    // Resolves once no model is being changed.
    settled: () => work,
    state: () => state,
    // Before Start: the model whose turn it is drives, also when Start is pressed before the app has
    // loaded any (it always loads v1 first).
    async prepare() {
      if (state.why === 'starting' && !oneModel()) {
        await engine.ready().catch(() => {}); // Start itself reports a model that does not load
        refresh();
      }
      let seen;
      do {
        seen = work;
        await seen; // eslint-disable-line no-await-in-loop
      } while (seen !== work);
    },
    // Start was pressed: the panel's model drives, so the next turn is the other's (it is loaded once
    // this recording ends).
    started() {
      if (state.on) drove(mainNow());
    },
    // What runs now: the panel's model, and the one that listens in the second window or null.
    main: mainNow,
    second: () => (state.on ? other(mainNow()) : null),
    // The second model had to stop in this session.
    behind() {
      try {
        storage().setItem(BEHIND_KEY, JSON.stringify([...behindTimes(), Date.now()]));
      } catch (_) {
        /* it is tried again next session */
      }
    },
    subscribe(f) {
      listeners.add(f);
      return () => listeners.delete(f);
    },
  };
}

let one = null;
// The app's own (the main window only).
function ab() {
  if (!one) {
    /* eslint-disable global-require */
    const recordingAsk = require('./recording');
    one = createAb({
      engine: require('../engine'),
      choice: require('../engine/model-choice'),
      speechModel: require('../engine/speech-model'),
      second: require('../second/client'),
      storage: () => window.localStorage,
      recording: () => recordingAsk.state().autopilot || recordingAsk.state().search,
      memory: () => require('os').totalmem(),
      wait: (ms) =>
        new Promise((ok) => {
          setTimeout(ok, ms);
        }),
    });
    /* eslint-enable global-require */
    recordingAsk.subscribe((s) => {
      if (!s.autopilot && !s.search) one.refresh();
    });
    one.refresh();
  }
  return one;
}

module.exports = { ab, createAb, BEHIND_KEY, BEHIND_MAX };
