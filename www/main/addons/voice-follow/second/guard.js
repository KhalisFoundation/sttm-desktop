// The second window cannot reach the sangat's screen. Its harness runs hidden and writes nothing to
// the store, and this is the lock behind that: the store's own messages (to the projector, the
// overlay, the phones) and any other message are dropped, all but the second window's channel and
// @electron/remote's own.
const CHANNEL = 'voice-follow:second';
const passes = (channel) => channel === CHANNEL || /^REMOTE_/.test(channel);

/* eslint-disable no-param-reassign */
function lockIpc(ipcRenderer) {
  const send = ipcRenderer.send.bind(ipcRenderer);
  ipcRenderer.send = (channel, ...args) => {
    if (passes(channel)) send(channel, ...args);
  };
  ipcRenderer.sendToHost = () => {};
}
/* eslint-enable no-param-reassign */

module.exports = { lockIpc };
