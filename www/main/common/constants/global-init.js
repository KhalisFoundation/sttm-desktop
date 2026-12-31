import { SOCKET_SCRIPT_SOURCE } from './api-urls';

let socketScript = null;

// Loads the socket.io client from the sync server, once. Resolves with
// window.io when the script has run. If it fails to load, the next call
// tries again.
export const loadSocketScript = () => {
  if (window.io !== undefined) {
    return Promise.resolve(window.io);
  }
  if (!socketScript) {
    socketScript = new Promise((resolve, reject) => {
      const stale = document.querySelector(`script[src="${SOCKET_SCRIPT_SOURCE}"]`);
      if (stale) {
        stale.remove();
      }
      const script = document.createElement('script');
      script.src = SOCKET_SCRIPT_SOURCE;
      script.onload = () => {
        if (window.io !== undefined) {
          resolve(window.io);
        } else {
          script.onerror();
        }
      };
      script.onerror = () => {
        script.remove();
        socketScript = null;
        reject(new Error(`Could not load ${SOCKET_SCRIPT_SOURCE}`));
      };
      document.body.appendChild(script);
    });
  }
  return socketScript;
};

const globalInit = {
  socket: () => {
    // Start loading the socket.io client early, so Sync rarely has to wait.
    loadSocketScript().catch(() => {});
  },
};

export default globalInit;
