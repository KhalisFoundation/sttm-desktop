import axios from 'axios';

import Noty from 'noty';

import { API_ENDPOINT as SYNC_API_URL, loadSocketScript } from '../../../common/constants';
import { i18n } from '../../../common/i18n';

const remote = require('@electron/remote');

const { store } = remote.require('./app');
const analytics = remote.getGlobal('analytics');

// How long Sync waits for the socket.io client to load, and then for its
// socket to connect, before it gives up and says it couldn't get a code.
const SCRIPT_TIMEOUT_MS = 15000;
const CONNECT_TIMEOUT_MS = 15000;
// How long Sync keeps reconnecting a dropped socket before it treats its
// session as gone.
const RECONNECT_GIVE_UP_MS = 2 * 60 * 1000;

// Told when the socket drops ('reconnecting'), comes back ('connected'), or
// its session is gone ('gone'). Set by BaniController with onStatusChange.
let statusListener = () => {};
let giveUpTimer = null;
// Whether the server knows which socket of this session is the desktop's. It
// then tells the desktop which device each message came from (`sender`).
let knownAsHost = false;

function stopGiveUpTimer() {
  clearTimeout(giveUpTimer);
  giveUpTimer = null;
}

function withTimeout(promise, ms, message) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(message)), ms);
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error) => {
        clearTimeout(timer);
        reject(error);
      },
    );
  });
}

// Opens the socket for a sync code. Resolves with it once it has connected.
// Websocket first: it is one connection, while long-polling needs every
// request to reach the same copy of the API. tryAllTransports (Socket.IO 4.8
// client, which the API serves) falls back to polling where websockets are
// blocked. A Socket.IO 2 client ignores it and uses websocket only.
// `hostKey` is what the server gave this desktop with the code, if it gives
// one: it shows the server that this socket is the desktop's, also when it
// reconnects.
async function connectSocket(io, namespaceString, hostKey) {
  const socket = io(`${SYNC_API_URL}/${namespaceString}`, {
    transports: ['websocket', 'polling'],
    tryAllTransports: true,
    ...(hostKey && { auth: { hostKey } }),
  });
  try {
    await withTimeout(
      new Promise((resolve) => {
        socket.once('connect', resolve);
      }),
      CONNECT_TIMEOUT_MS,
      'The sync socket did not connect',
    );
    return socket;
  } catch (error) {
    socket.disconnect();
    throw error;
  }
}

// The session behind the socket is gone: ended on the server, refused when
// the socket reconnected, or not reachable for too long. Closes our side
// once and says so.
function sessionGone(socket, reason) {
  if (socket !== window.socket) {
    return;
  }
  stopGiveUpTimer();
  const code = window.namespaceString;
  window.socket = null;
  window.namespaceString = null;
  knownAsHost = false;
  socket.disconnect();
  if (reason === 'unreachable') {
    // The server may still hold the session. Release it if we can.
    axios.request(`${SYNC_API_URL}/sync/end/${code}`).catch(() => {});
  }
  analytics.trackEvent({
    category: 'sync',
    action: 'sessionGone',
    label: reason,
  });
  statusListener('gone');
}

// Follows a connected socket. socket.io reconnects it on its own after a
// drop (its default, retrying every 1 to 5 s), but not after the server ends
// the session or refuses its code.
function watchSocket(socket) {
  socket.on('disconnect', (reason) => {
    if (socket !== window.socket || reason === 'io client disconnect') {
      return;
    }
    if (reason === 'io server disconnect') {
      sessionGone(socket, 'ended');
      return;
    }
    if (!giveUpTimer) {
      giveUpTimer = setTimeout(() => sessionGone(socket, 'unreachable'), RECONNECT_GIVE_UP_MS);
    }
    statusListener('reconnecting');
  });
  socket.on('connect', () => {
    if (socket === window.socket && giveUpTimer) {
      stopGiveUpTimer();
      statusListener('connected');
    }
  });
  // The server ends a session (or lets an empty one time out) with 'close'.
  socket.on('close', () => sessionGone(socket, 'ended'));
  // The server refuses a code it no longer has ('Invalid namespace'). The
  // socket.io 2 client gets that as 'error', the 4 client as a
  // 'connect_error' that stops it reconnecting.
  socket.on('error', () => sessionGone(socket, 'refused'));
  socket.on('connect_error', (error) => {
    if (socket.active === false || (error && error.message === 'Invalid namespace')) {
      sessionGone(socket, 'refused');
    }
  });
}

// Gets a new sync code and connects its socket. Returns the code only once
// the socket is connected, so a code that is shown can always be joined.
// With `quiet`, a failure isn't shown as a modal message, for when Sync gets
// a new code by itself in the middle of a program.
async function getNewCode(host, quiet) {
  let namespaceString = null;

  try {
    const io = await withTimeout(
      loadSocketScript(),
      SCRIPT_TIMEOUT_MS,
      'The socket.io client did not load',
    );

    const currentTimestamp = new Date().getTime();
    // hostKey=1 asks for a key for this desktop. A server that has none to
    // give answers as before.
    const beginUrl = `${SYNC_API_URL}/sync/begin/${host}?ts=${currentTimestamp}&hostKey=1`;
    const response = await axios.request(beginUrl);
    const { data: result } = response;
    ({ namespaceString } = result.data);
    const hostKey = typeof result.data.hostKey === 'string' ? result.data.hostKey : null;

    if (window.socket) {
      window.socket.disconnect();
    }
    stopGiveUpTimer();
    knownAsHost = false;
    window.socket = await connectSocket(io, namespaceString, hostKey);
    window.namespaceString = namespaceString;
    knownAsHost = Boolean(hostKey);
    watchSocket(window.socket);

    return namespaceString;
  } catch (error) {
    if (namespaceString) {
      // The server made a code we couldn't connect to. Release it.
      axios.request(`${SYNC_API_URL}/sync/end/${namespaceString}`).catch(() => {});
    }
    analytics.trackEvent({
      category: 'sync',
      action: 'error',
      // The message only: an axios error can't be sent to the main process.
      value: error.message,
    });
    new Noty({
      type: 'error',
      text: i18n.t('TOOLBAR.SYNC_CONTROLLER.CODE_ERR'),
      timeout: 3000,
      modal: !quiet,
    }).show();
    return null;
  }
}

const shareSync = {
  async tryConnection(quiet = false) {
    const host = store.get('userId');

    // Reuse the current code if the server still has it and its socket is
    // open (socket.io reconnects it on its own); otherwise get a new code.
    if (window.socket && window.namespaceString) {
      try {
        await axios.get(`${SYNC_API_URL}/sync/join/${window.namespaceString}`);
        return window.namespaceString;
      } catch (e) {
        // The server no longer has this code.
      }
    }

    return getNewCode(host, quiet);
  },
  onStatusChange(listener) {
    statusListener = listener;
  },
  /** Whether messages from the online session say which device sent them. */
  namesSenders() {
    return knownAsHost;
  },
  addEvent(event, data) {
    if (window.socket) {
      window.socket.emit(event, data);
    }
  },
  addListener(event, cb) {
    if (window.socket) {
      window.socket.on(event, cb);
    }
  },
  async onEnd(namespaceString) {
    // Let go of the socket first: ending the session makes the server send
    // it 'close', which mustn't be taken for a session that died.
    const { socket } = window;
    stopGiveUpTimer();
    window.socket = null;
    window.namespaceString = null;
    knownAsHost = false;
    try {
      await axios.request(`${SYNC_API_URL}/sync/end/${namespaceString}`);
    } catch (e) {
      // Offline or already ended: close our side anyway.
    } finally {
      if (socket) {
        socket.disconnect();
      }
    }
  },
};

export default shareSync;
