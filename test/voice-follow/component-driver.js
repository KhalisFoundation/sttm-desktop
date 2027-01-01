// Headless diagnostic driver for the actual VoiceFollow component. The component,
// full Realm search, ONNX recognizer, follower and decision policy run unchanged.
// Only React rendering, Electron path lookup, and microphone hardware are mocked.
// A test-only bridge is inserted in memory; nothing is added to the shipped UI.
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { createRequire } = require('module');
const babel = require('@babel/core');
const { slideStrings } = require('../../www/main/common/constants/slidedb');
const DRIVER_SHA256 = require('crypto')
  .createHash('sha256')
  .update(fs.readFileSync(__filename))
  .digest('hex');

const ROOT = path.resolve(__dirname, '../..');
const REPLAY_START = Date.UTC(2026, 0, 1);
// What the component imports only to draw (these tests and a replay have no screen).
const isDrawingOnly = (id) =>
  /\/(common\/sttm-ui|results-translit)$/.test(id) ||
  /^(react-dom|\.\/(autopilotSlot|AudioCaptureIcon|AutopilotSettingsMenu|AutopilotSettingsPanel|HwCheck|HelpLinks|MicAdvice|ModelDownload|PresenceCheck|phoneLink|PhoneMic)(\.jsx)?)$/.test(
    id,
  );
const drawnNothing = new Proxy(() => null, {
  get: (t, k) => (k === '__esModule' ? true : k === 'then' ? undefined : () => null),
});
// Opening content in a navigator pane: nothing to show it in.
const noPane = { __esModule: true, default: () => () => {} };
const COMPONENT = path.join(ROOT, 'www/main/addons/voice-follow/components/VoiceFollow.jsx');

async function createDriver({
  model,
  userData,
  sampleRate = 16000,
  onEvent = () => {},
  source,
  engineOverride,
  initialNavigator = {},
  onState = () => {},
  audioHooks = {},
  databaseHooks = {},
  retrievalHooks = {},
  eventClock,
  traceRecognizerInputs = false,
  // A whole recording through the real engine, the same on every run (test/ci): the component's clock
  // is the audio's, and each piece of audio waits until all the work it started is done.
  replay = false,
  // The app part of the store, the Autopilot tab's node, and each effect as (run, deps): effects do not
  // run here by themselves.
  appState = {},
  autopilotSlot = null,
  onEffect = () => {},
} = {}) {
  const { Infer, norm } = require('../../www/main/addons/voice-follow/engine/infer');
  const { Recognizer } = require('../../www/main/addons/voice-follow/engine/recognizer');
  const { Follower } = require('../../www/main/addons/voice-follow/engine/follower');
  const { SP } = require('../../www/main/addons/voice-follow/engine/sentencepiece');
  const { partialRatio } = require('../../www/main/addons/voice-follow/engine/fuzz');
  const infer = engineOverride || replay ? null : await Infer.create(model);
  const sp = SP.load();
  const modules = new Map();
  const realmHandles = new Set();
  const pending = new Set();
  let bridge;
  let port;
  let now = 0;
  const errors = [];
  const emit = (type, fields = {}) =>
    onEvent({ t: eventClock ? eventClock() : now, type, ...fields });
  const track = (p) => {
    pending.add(p);
    p.then(
      () => pending.delete(p),
      (e) => {
        pending.delete(p);
        errors.push(e);
        emit('component-error', { message: String(e), stack: e.stack });
      },
    );
    return p;
  };
  // A Shabad ID that does not exist (the one after Raagmala) is never answered; the component stops
  // waiting for it after 4 s, and so does the driver.
  const trackRead = (p) => {
    let timer;
    const limit = new Promise((resolve) => {
      timer = setTimeout(resolve, 4500);
    });
    track(Promise.race([p, limit]).finally(() => clearTimeout(timer)));
    return p;
  };
  const actions = {
    navigator: {
      setActiveVerseId: (verseId) => emit('verse', { verseId }),
      setLineNumber: () => {},
      setIsMiscSlide: (visible) => {
        if (bridge) bridge.isMiscSlideRef.current = visible;
        emit('seeking', { visible });
      },
      // Which slide, never its text: a Guru Sahib's name (1 to 11, as on the Dhan Guru buttons) or Waheguru.
      setMiscSlideText: (text) =>
        emit('slide', {
          guru: slideStrings.dhanguruStrings.findIndex((x) => x.gurmukhi === text) + 1 || null,
        }),
    },
    app: {
      setOverlayScreen: () => {},
      setAutopilotStartAsked: (asked) => emit('start-asked', { asked }),
    },
    userSettings: {},
  };
  if (replay) {
    // A Bani opens as in Sundar Gutka: reported as content 'bani:<id>'. Any other store action the
    // component calls changes nothing that a replay looks at.
    actions.navigator.setSundarGutkaBaniId = (id) => emit('shabad', { shabadId: `bani:${id}` });
    Object.keys(actions).forEach((group) => {
      actions[group] = new Proxy(actions[group], { get: (t, k) => t[k] || (() => {}) });
    });
  }
  const state = {
    app: appState,
    navigator: initialNavigator,
    userSettings: { baniLength: 'short' },
  };
  // Every state setter reports to onState(value, setterName): the name is the one the component
  // gives the setter (see the useState marker in load), so a test can say which state changed.
  const useState = (value) => [value, (next) => onState(next)];
  useState.named = (name) => (value) => [value, (next) => onState(next, name)];
  const react = {
    useState,
    useRef: (value) => ({ current: value }),
    useCallback: (fn) => fn,
    useEffect: onEffect,
    createElement: () => null,
  };
  let recognizerGeneration = 0;
  const nativeEngine = {
    norm,
    partialRatio,
    ready: async () => infer,
    isReady: () => true,
    createRecognizer: async (opts) => {
      const generation = ++recognizerGeneration;
      const recInfer = traceRecognizerInputs ? Object.create(infer) : infer;
      if (traceRecognizerInputs) {
        recInfer.emissions = (pcm) => {
          emit('recognizer-window', {
            generation,
            samples: pcm.length,
            floatPcmSha256: require('crypto')
              .createHash('sha256')
              .update(Buffer.from(pcm.buffer, pcm.byteOffset, pcm.byteLength))
              .digest('hex'),
          });
          return infer.emissions(pcm);
        };
        emit('recognizer-created', { generation, ...opts });
      }
      const rec = new Recognizer(recInfer, opts);
      return {
        createFinder: (ask) => rec.createFinder(ask),
        push: async (pcm) => {
          const before = performance.now();
          const out = await rec.push(pcm);
          if (out) emit('transcript', { ...out, inferenceMs: performance.now() - before });
          return out;
        },
      };
    },
    createFollower: async (lines, opts) => {
      const fol = new Follower(infer, sp, lines, opts);
      return {
        push: async (pcm) => {
          const out = await fol.push(pcm);
          if (out) emit('follower', out);
          return out;
        },
      };
    },
  };
  const appEngine = () => require('../../www/main/addons/voice-follow/engine');
  const testEngine = engineOverride
    ? {
        norm,
        partialRatio,
        ...engineOverride,
        // a test's own recognizer finds nothing by sound unless it says otherwise
        createRecognizer: async (...args) => {
          const rec = await engineOverride.createRecognizer(...args);
          return rec && { createFinder: () => ({ look: async () => null }), ...rec };
        },
      }
    : nativeEngine;
  const engine = replay && !engineOverride ? appEngine() : testEngine;
  class AudioContext {
    constructor() {
      this.sampleRate = sampleRate;
      this.audioWorklet = { addModule: audioHooks.addModule || (async () => {}) };
    }

    createMediaStreamSource() {
      return { connect() {}, disconnect() {} };
    }

    close() {
      audioHooks.onContextClosed?.();
    }
  }
  class AudioWorkletNode {
    constructor() {
      this.port = {};
      port = this.port;
      audioHooks.onNodeCreated?.();
    }

    disconnect() {}
  }
  class AudioDate extends Date {
    constructor(...args) {
      if (args.length) super(...args);
      else super(AudioDate.now());
    }

    static now() {
      return REPLAY_START + Math.round(now * 1000);
    }
  }
  const memory = new Map();
  const localStorage = {
    getItem: (k) => (memory.has(k) ? memory.get(k) : null),
    setItem: (k, v) => memory.set(k, String(v)),
    removeItem: (k) => memory.delete(k),
  };
  const events = { addEventListener() {}, removeEventListener() {}, dispatchEvent() {} };
  const replayGlobals = {
    Date: AudioDate,
    window: { AudioContext, localStorage, matchMedia: () => ({ matches: false }), ...events },
    document: { hidden: false, visibilityState: 'visible', querySelector: () => null, ...events },
    localStorage,
    process,
    setInterval: () => 0,
    clearInterval() {},
    CustomEvent: class {},
    requestAnimationFrame: () => 0,
    cancelAnimationFrame() {},
  };
  const context = vm.createContext({
    console,
    process,
    Buffer,
    Float32Array,
    Float64Array,
    Int32Array,
    BigInt64Array,
    Map,
    Set,
    Promise,
    performance,
    setTimeout,
    clearTimeout,
    AbortController,
    window: { AudioContext },
    AudioWorkletNode,
    navigator: {
      mediaDevices: {
        getUserMedia: audioHooks.getUserMedia || (async () => ({ getTracks: () => [] })),
      },
    },
    Blob: class {},
    URL: { createObjectURL: () => 'test-worklet', revokeObjectURL() {} },
    __capture: (value) => {
      bridge = value;
    },
    __recordSwitch: (value) => emit('switch-comparison', value),
    __recordBackstop: (value) => emit('backstop-diagnostic', value),
    __trackDecision: (promise) => track(promise),
    ...(replay ? replayGlobals : {}),
  });
  function load(file, componentSource) {
    if (modules.has(file)) return modules.get(file).exports;
    const mod = { exports: {} };
    modules.set(file, mod);
    const localRequire = createRequire(file);
    function requireForTest(id) {
      if (id === 'realm') {
        const Realm = localRequire(id);
        return {
          open: async (config) => {
            const realm = await Realm.open(config);
            realmHandles.add(realm);
            return realm;
          },
        };
      }
      if (id === 'react') return react;
      if (id === 'easy-peasy')
        return { useStoreState: (f) => f(state), useStoreActions: (f) => f(actions) };
      if (replay && (id === 'electron' || id === '@electron/remote')) return localRequire(id);
      if (id === 'electron')
        return { app: { getPath: () => userData }, ipcRenderer: { on() {}, send() {} }, shell: {} };
      if (id === '@electron/remote') return { app: { getPath: () => userData } };
      // The downloaded English translations open their own database: no test here reads them.
      if (id.endsWith('/banidb/pss-db'))
        return { isAiSource: () => false, onUpdate: () => () => {} };
      if (id.endsWith('/hooks/use-new-shabad'))
        return { useNewShabad: () => (shabadId, verseId) => emit('shabad', { shabadId, verseId }) };
      if (replay && id.endsWith('/utils/load-bani')) {
        // The Bani's rows from the database, as navigator/utils/load-bani.js returns them.
        const db = () => load(path.join(ROOT, 'www/main/banidb/index.js'));
        return {
          loadBani: (baniId, baniLength) =>
            track(
              db()
                .loadBani(baniId, baniLength)
                .then((rows) =>
                  Array.from(rows)
                    .filter((row) => row.MangalPosition !== 'above')
                    .map((row) => row.Custom || row.Verse || row)
                    .filter(Boolean),
                ),
            ),
        };
      }
      if (id.endsWith('/utils/load-bani')) return { loadBani: async () => [] };
      if (id.endsWith('/update-multipane')) return noPane;
      if (id === './autopilotSlot') return { useAutopilotSlot: () => autopilotSlot };
      if (isDrawingOnly(id)) return drawnNothing;
      if (id.endsWith('/constants/slidedb')) return { slideStrings };
      if (id.endsWith('/common/i18n')) return { i18n: { t: (key) => key } };
      if (id === '../engine') return engine;
      if (id === '../engine/retrieval/renderer-client') {
        // Headless behavior replay uses the exact index through an asynchronous
        // adapter. Real Electron IPC/helper transport is verified separately;
        // this adapter must not be described as a paced runtime/capture test.
        return {
          createRendererRetrieval: () => {
            if (retrievalHooks.createClient) return retrievalHooks.createClient();
            if (engineOverride) {
              // Existing lifecycle tests inject acoustic engines and never score
              // retrieval. Decision tests supply an explicit controllable client.
              return {
                state: 'ready',
                ready: Promise.resolve({ rows: 0 }),
                search: async () => [],
                dispose: async () => {},
              };
            }
            const { readCorpus } = require('./canonical-corpus');
            const {
              TextIndex,
            } = require('../../www/main/addons/voice-follow/engine/retrieval/text-index');
            let index;
            const client = { state: 'starting', size: 0 };
            client.ready = readCorpus(userData, {
              retainRealm: (realm) => realmHandles.add(realm),
            }).then((rows) => {
              if (client.state === 'closed') throw new Error('Retrieval closed');
              index = new TextIndex(rows);
              client.state = 'ready';
              client.size = new Set(rows.map((row) => row.shabadId)).size;
              return { rows: rows.length };
            });
            track(client.ready.catch(() => {}));
            client.search = (text, cap, { signal } = {}) => {
              const job = (async () => {
                await client.ready;
                if (retrievalHooks.beforeSearch) await retrievalHooks.beforeSearch(text, cap);
                if (client.state === 'closed' || signal?.aborted) {
                  const error = new Error('Retrieval cancelled');
                  error.name = 'AbortError';
                  throw error;
                }
                const candidates = index.search(text, cap);
                emit('text-retrieval', { candidates });
                return candidates;
              })();
              track(job.catch(() => {}));
              return job;
            };
            client.dispose = async () => {
              client.state = 'closed';
            };
            return client;
          },
        };
      }
      if (id === '../../../banidb') {
        const db = load(path.join(ROOT, 'www/main/banidb/index.js'));
        const wrapped = { ...db };
        for (const key of ['query', 'loadShabad', 'loadFirstLetterIndex', 'getVerse']) {
          wrapped[key] = (...args) =>
            trackRead(
              db[key](...args).then((result) => {
                const finish = () => {
                  if (key === 'query')
                    emit('retrieval', {
                      query: args[0],
                      searchType: args[1],
                      ids: Array.from(result, (r) => r.Shabads[0]?.ShabadID),
                    });
                  return result;
                };
                return databaseHooks.beforeResult
                  ? Promise.resolve(databaseHooks.beforeResult(key, args)).then(finish)
                  : finish();
              }),
            );
        }
        return wrapped;
      }
      if (id.startsWith('.') && file.includes('/banidb/')) return load(localRequire.resolve(id));
      if (id.endsWith('/filter-verse-items')) return load(localRequire.resolve(id));
      return localRequire(id);
    }
    let code = componentSource || fs.readFileSync(file, 'utf8');
    if (file === COMPONENT) {
      // Name each state setter for onState (in memory only; the setter itself is unchanged).
      const stateMarker = /(const \[\w*,\s*(\w+)\] = useState)\(/g;
      if (!stateMarker.test(code)) throw new Error('useState marker changed; update driver.');
      code = code.replace(stateMarker, "$1.named('$2')(");
      if (eventClock || replay) {
        // Tracking only affects final draining; live delivery never awaits it.
        code = code.replace(
          /handleTranscript\((r?out\.text)\)/g,
          '__trackDecision(handleTranscript($1))',
        );
      }
      const comparisonMarker = '        setSwitchView({';
      if (code.split(comparisonMarker).length !== 2)
        throw new Error('Switch-comparison marker changed');
      code = code.replace(
        comparisonMarker,
        `        __recordSwitch({ current: curId, currentScore: sCurFull,
          candidate: leadSlot.shabadId, candidateScore: leadSlot.lastScore,
          wins: leadSlot.wins, hypLen: hypFull.length });
${comparisonMarker}`,
      );
      const marker = "  const listening = status === 'listening' || status === 'connecting';";
      if (!code.includes(marker))
        throw new Error('Component test bridge marker changed; update driver explicitly.');
      code = code.replace(
        marker,
        `
        __capture({ closeIndex: () => warmIndex.reset(), visibleRef, micIdRef, micHereRef, takeOver: () => takeOver(), start, startDetect, startAutopilot, stop, autopilotLock, handleTranscript, chainRef, isMiscSlideRef,
          ngRaise, ngTakeDown, ngNoteSlide, sevadaarLineRef, vfScreenRef, seekingRef, pickName,
          snapshot: () => ({ phase: phaseRef.current, current: currentShabadIdRef.current,
            hold: ngRef.current.hold && ngRef.current.hold.kind, locking: lockingRef.current, votes: [...detectVotesRef.current.entries()],
            vote: switchCandRef.current && { id: switchCandRef.current.shabadId, wins: switchCandRef.current.wins, score: switchCandRef.current.lastScore },
            backstop: backstopRef.current && { id: backstopRef.current.shabadId, wins: backstopRef.current.wins, score: backstopRef.current.lastScore },
            cacheSize: lineCacheRef.current.size, indexSize: warmIndex.get()?.size || 0,
            retrievalReady: !!warmIndex.get(),
            named: ngRef.current.listed, seeking: seekingRef.current, cursor: curCursorRef.current }) });
        ${marker}`,
      );
    }
    if (file.endsWith('.jsx') || code.includes('export const')) {
      code = babel.transformSync(code, {
        filename: file,
        configFile: false,
        babelrc: false,
        presets: [
          [require.resolve('@babel/preset-env'), { targets: { node: '18' } }],
          require.resolve('@babel/preset-react'),
        ],
      }).code;
    }
    vm.runInContext(`(function(require,module,exports){${code}\n})`, context, { filename: file })(
      requireForTest,
      mod,
      mod.exports,
    );
    return mod.exports;
  }
  const exported = load(COMPONENT, source);
  exported.default({ isOpen: true, onScreenClose() {} });
  async function settle() {
    for (let i = 0; i < 100; i += 1) {
      await new Promise(setImmediate);
      if (pending.size) await Promise.allSettled([...pending]);
      if (errors.length) throw errors.shift();
      if (!pending.size && !bridge.snapshot().locking) return;
    }
    throw new Error('Component did not settle');
  }
  // Start was pressed in the panel (takeOver in the component): the run is a visible one and
  // drives the screen. Without it the component follows as a hidden run and writes nothing to
  // the screen, so no test could see a late write. It stays set after Stop: a write that lands
  // after Stop must then be held back by the component's own session checks.
  const pressStart = () => {
    bridge.visibleRef.current = true;
  };
  return {
    // Raw startup entry points allow cancellation tests to complete without
    // requiring an audio handler that a cancelled start must never install.
    begin: (mode = 'autopilot') => {
      pressStart();
      return { autopilot: bridge.startAutopilot, detect: bridge.startDetect, manual: bridge.start }[
        mode
      ]();
    },
    // The hidden run, before anyone presses Start.
    beginHidden: () => bridge.startAutopilot(),
    start: async () => {
      pressStart();
      await bridge.startAutopilot();
      await settle();
      if (!port?.onmessage) throw new Error('No audio handler');
    },
    startManual: async () => {
      pressStart();
      await bridge.start();
      await settle();
      if (!port?.onmessage) throw new Error('No manual audio handler');
    },
    push: async (pcm, t) => {
      now = t;
      port.onmessage({ data: pcm.buffer.slice(pcm.byteOffset, pcm.byteOffset + pcm.byteLength) });
      await bridge.chainRef.current;
      await settle();
      return bridge.snapshot();
    },
    // Wall-paced producers must deliver without waiting for either inference or
    // decisions. This preserves the component's own queue/backlog behavior.
    enqueue: (pcm, t) => {
      now = t;
      if (!port?.onmessage) throw new Error('No audio handler');
      port.onmessage({ data: pcm.buffer.slice(pcm.byteOffset, pcm.byteOffset + pcm.byteLength) });
      return bridge.chainRef.current;
    },
    drain: async () => {
      await bridge.chainRef.current;
      await settle();
    },
    transcript: async (text, t) => {
      now = t;
      await bridge.handleTranscript(text);
      await settle();
      return bridge.snapshot();
    },
    lock: async (candidate, opts) => {
      await bridge.autopilotLock(candidate, opts);
      await settle();
    },
    // The Ardas is recognised.
    ardas: () => bridge.ngRaise('ardas', 'ardas'),
    // What the sevadaar does on the screen (React effects do not run here, so what they call is called).
    dismissSlide: () => {
      bridge.isMiscSlideRef.current = false;
      if (bridge.snapshot().hold) bridge.ngTakeDown('sevadaar');
    },
    // A Shabad opened by hand, as the screen tells it (its key is not Autopilot's).
    ownShabad: (key) => {
      bridge.vfScreenRef.current.screenKey = key;
    },
    // Our Waheguru slide while another Shabad is checked; closed by the sevadaar (up: false).
    seekingSlide: ({ up = true } = {}) => {
      bridge.seekingRef.current = true;
      bridge.isMiscSlideRef.current = up;
    },
    ownSlide: () => {
      bridge.isMiscSlideRef.current = true;
      bridge.ngNoteSlide('', true);
    },
    // "Show" on the Guru Sahib's name in the panel's list (its place in dhanguruStrings).
    pickName: (guru) => bridge.pickName(guru),
    chooseLine: (verseId) => bridge.sevadaarLineRef.current(verseId, bridge.snapshot().current),
    stopSession: async () => {
      bridge.stop();
      await settle();
    },
    // A microphone picked on the start screen or in the connection guide, and then Start.
    chooseMic: (deviceId) => {
      bridge.micIdRef.current = deviceId;
    },
    pluggedIn: (ids) => {
      bridge.micHereRef.current = (id) => ids.includes(id);
    },
    takeOver: async () => {
      await bridge.takeOver();
      await settle();
    },
    cancelSession: () => bridge.stop(),
    snapshot: () => bridge.snapshot(),
    stop: async () => {
      bridge.stop();
      try {
        await settle();
      } finally {
        // settle awaits tracked work before surfacing its error. Native resources
        // still need releasing when a completed decision failed.
        try {
          if (infer) await infer.sess.release();
        } finally {
          for (const realm of realmHandles) if (!realm.isClosed) realm.close();
          realmHandles.clear();
        }
      }
    },
    // The window goes away: the search index, kept warm across Start and Stop, is let go.
    // A test file that starts many components calls this after stop, or each one's index stays
    // in memory until the file ends.
    close: () => bridge.closeIndex(),
  };
}

module.exports = { createDriver, COMPONENT, DRIVER_SHA256 };
