// The hidden second window (A/B): the same harness as the panel (VoiceFollow.jsx), never started by
// the sevadaar, so it follows in the shadow, on the audio the main window sends and with another
// speech model. It writes its timeline into the session's folder (bus.js, member) and nothing else.
/* eslint-disable global-require */
const { ipcRenderer } = require('electron');

require('./guard').lockIpc(ipcRenderer); // before any app module

const CHANNEL = 'voice-follow:second';
const query = new URLSearchParams(window.location.search);
// The full model of this pack, always: no streaming model, no choice by speed (speech-model.js).
process.env.VF_SPEECH_MODEL =
  require('../engine/speech-model').bundledPack(query.get('pack')) || '';

const send = (msg) => ipcRenderer.send(CHANNEL, msg);

function boot(root) {
  const React = require('react');
  const { StoreProvider } = require('easy-peasy');
  const { createRoot } = require('react-dom/client');
  if (!process.env.VF_SPEECH_MODEL) {
    send({ type: 'gone', reason: `no speech model ${query.get('pack')}` });
    return;
  }
  const { vfAnalytics } = require('../components/vfAnalytics');
  vfAnalytics.setAllowed(false); // the main window counts the run
  const bus = require('../shadow/bus');
  const feed = require('./feed');
  feed.markSecond();
  const { watch } = require('./watch');
  const GlobalState = require('../../../common/store/GlobalState').default;
  const VoiceFollow = require('../components/VoiceFollow').default;
  const engine = require('../engine');

  ipcRenderer.on(CHANNEL, (_e, msg) => {
    if (msg.type === 'audio') {
      if (feed.current()) feed.current().push(msg.pcm);
    } else if (msg.type === 'start') {
      feed.open(msg.rate, 'main window');
      watch.arm((why) => send({ type: 'behind', where: 'second', ...why }));
      if (bus.sessionDir() !== msg.dir) bus.begin(msg.dir, msg.t0, { member: msg.file });
      engine.ready().then(
        (infer) => send({ type: 'listening', model: infer.model.name }),
        () => {}, // said below
      );
    } else if (msg.type === 'stop') {
      watch.arm(null);
      bus.end();
      feed.close();
    }
  });
  createRoot(root).render(
    <StoreProvider store={GlobalState}>
      <VoiceFollow />
    </StoreProvider>,
  );
  send({ type: 'up' });
  engine.ready().then(
    (infer) => send({ type: 'ready', model: infer.model.name }),
    (e) => send({ type: 'gone', reason: e.message }),
  );
}

module.exports = { boot };
