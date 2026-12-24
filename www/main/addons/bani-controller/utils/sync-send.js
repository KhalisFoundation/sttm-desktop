// What the desktop sends to Sync goes to the online session (through the
// sync server) and to devices connected over the local network.

export const isSyncOn = () => Boolean(window.socket || window.localSync);

export const sendToSync = (data) => {
  if (window.socket) {
    window.socket.emit('data', data);
  }
  if (window.localSync) {
    window.localSync.host.send(data);
  }
};
