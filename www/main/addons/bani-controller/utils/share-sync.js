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
async function connectSocket(io, namespaceString) {
  const socket = io(`${SYNC_API_URL}/${namespaceString}`);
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

// Gets a new sync code and connects its socket. Returns the code only once
// the socket is connected, so a code that is shown can always be joined.
async function getNewCode(host) {
  let namespaceString = null;

  try {
    const io = await withTimeout(
      loadSocketScript(),
      SCRIPT_TIMEOUT_MS,
      'The socket.io client did not load',
    );

    const currentTimestamp = new Date().getTime();
    const beginUrl = `${SYNC_API_URL}/sync/begin/${host}?ts=${currentTimestamp}`;
    const response = await axios.request(beginUrl);
    const { data: result } = response;
    ({ namespaceString } = result.data);

    if (window.socket) {
      window.socket.disconnect();
    }
    window.socket = await connectSocket(io, namespaceString);
    window.namespaceString = namespaceString;

    return namespaceString;
  } catch (error) {
    if (namespaceString) {
      // The server made a code we couldn't connect to. Release it.
      axios.request(`${SYNC_API_URL}/sync/end/${namespaceString}`).catch(() => {});
    }
    analytics.trackEvent({
      category: 'sync',
      action: 'error',
      value: error,
    });
    new Noty({
      type: 'error',
      text: i18n.t('TOOLBAR.SYNC_CONTROLLER.CODE_ERR'),
      timeout: 3000,
      modal: true,
    }).show();
    return null;
  }
}

const shareSync = {
  async tryConnection() {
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

    return getNewCode(host);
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
    try {
      await axios.request(`${SYNC_API_URL}/sync/end/${namespaceString}`);
    } catch (e) {
      // Offline or already ended: close our side anyway.
    } finally {
      if (window.socket) {
        window.socket.disconnect();
      }
      window.socket = null;
      window.namespaceString = null;
    }
  },
};

export default shareSync;
