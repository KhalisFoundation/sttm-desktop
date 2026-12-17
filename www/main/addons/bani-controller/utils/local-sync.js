// Sync over the local network: controllers and Sangat Sync phones on the same
// Wi-Fi connect straight to this computer, with no sync server in between.
// It has its own PIN, separate from the online code's.

import { startPagesServer } from './local-network/pages-server';

const remote = require('@electron/remote');
const fs = require('fs');
const path = require('path');

const { readManifest } = require('./local-network/desktop-pages');

// UDP port phones connect to.
const PORT = 4000;
// TCP port the Bani Controller and Sangat Sync pages are served on (another
// free port when it's taken).
const PAGES_PORT = 4000;

// The desktop's key. Its fingerprint is in every local QR code, so it's kept:
// phones that saved the link can come back. A new one locks out old links.
const certificateFile = () =>
  path.join(remote.app.getPath('userData'), 'local-sync-certificate.json');

// The desktop's short name, e.g. "k7p2": announced on the Wi-Fi as
// sttm-k7p2.local, so phones can type it instead of scanning a QR code.
// Letters and digits that can't be confused with each other.
const NAME_LETTERS = 'abcdefghjkmnpqrstuvwxyz23456789';
const nameFile = () => path.join(remote.app.getPath('userData'), 'local-sync-name.json');
const makeName = () =>
  Array.from(
    { length: 4 },
    () => NAME_LETTERS[Math.floor(Math.random() * NAME_LETTERS.length)],
  ).join('');
const loadName = (fresh) => {
  if (!fresh) {
    try {
      const { name } = JSON.parse(fs.readFileSync(nameFile(), 'utf8'));
      if (/^[a-z0-9]{4}$/.test(name)) return name;
    } catch (error) {
      // none yet: make one
    }
  }
  const name = makeName();
  fs.writeFileSync(nameFile(), JSON.stringify({ name }));
  return name;
};

// The pages phones open. Local network sync is only on the new website
// (sttm-next) so far: move this to www when sttm-next replaces it there.
const pagesBase = () =>
  process.env.NODE_ENV === 'development'
    ? 'https://dev.sikhitothemax.org'
    : 'https://next.sikhitothemax.org';

// The pages phones can open from this computer: the ones built into the app
// from sttm-next's code (packaging/build-desktop-pages.js). Each release keeps
// the pages it was tested with; the website can't change them.
const bundledPages = () => path.join(remote.app.getAppPath(), 'www', 'desktop-pages');
const pagesDir = () => (readManifest(bundledPages()) ? bundledPages() : null);

const loadCertificate = (lib, fresh) => {
  const file = certificateFile();
  if (!fresh) {
    try {
      const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (lib.isCertificateUsable(saved)) return saved;
    } catch (error) {
      // none yet, or unreadable: make a new one
    }
  }
  const certificate = lib.createCertificate();
  fs.writeFileSync(file, JSON.stringify(certificate), { mode: 0o600 });
  return certificate;
};

const messageListeners = new Set();
const changeListeners = new Set();
const changed = () => changeListeners.forEach((listener) => listener(window.localSync));

/** Calls `listener(localSync)` when its links change (the pages server started). */
export const onLocalSyncChange = (listener) => {
  changeListeners.add(listener);
  return () => changeListeners.delete(listener);
};

/** Calls `listener(data, from)` for every message from a local device. */
export const onLocalMessage = (listener) => {
  messageListeners.add(listener);
  return () => messageListeners.delete(listener);
};

export const stopLocalSync = () => {
  if (window.localSync) {
    window.localSync.host.close();
    window.localSync.announcement.close();
    window.localSync.stopPages();
    window.localSync = null;
  }
};

/**
 * Starts listening for local devices. `newCode` makes a new key, so links
 * shown before stop working. Throws 'NO_NETWORK' when this computer isn't on
 * a local network.
 */
export const startLocalSync = ({ newCode = false } = {}) => {
  stopLocalSync();
  // eslint-disable-next-line global-require
  const lib = require('./local-network');
  const host = lib.startDirectHost({ port: PORT, certificate: loadCertificate(lib, newCode) });
  const [address] = host.addresses();
  if (!address) {
    host.close();
    throw new Error('NO_NETWORK');
  }
  const params = lib.directLinkParams(address);
  const base = pagesBase();
  host.on('message', (data, from) => messageListeners.forEach((listener) => listener(data, from)));
  const name = loadName(newCode);
  // eslint-disable-next-line global-require
  const { announceName } = require('./local-network/mdns-name');
  const announcement = announceName({ name: `sttm-${name}.local`, addresses: lib.localAddresses });
  const localSync = {
    host,
    announcement,
    name,
    pagesBase: base,
    pin: Math.floor(1000 + Math.random() * 8999),
    address,
    controllerLink: `${base}/control#${params}`,
    viewerLink: `${base}/sync#${params}`,
    // Set once this computer serves the pages itself: phones need no internet.
    pagesPort: null,
    stopPages: () => {},
  };
  window.localSync = localSync;

  // Links to the pages on this computer, once it has them and is serving.
  let server = null;
  const useLocalPages = () => {
    if (window.localSync !== localSync || !server || !pagesDir() || localSync.pagesPort) return;
    const pagesUrl = `http://${address.host}:${server.port}`;
    Object.assign(localSync, {
      pagesPort: server.port,
      controllerLink: `${pagesUrl}/control#${params}`,
      viewerLink: `${pagesUrl}/sync#${params}`,
    });
    changed();
  };
  startPagesServer({
    port: PAGES_PORT,
    pagesDir,
    // The address the phone reached, which may differ from the one in the QR code.
    linkParams: (localAddress) =>
      lib.directLinkParams({
        ...address,
        host: lib.localAddresses().includes(localAddress) ? localAddress : address.host,
      }),
  })
    .then((started) => {
      if (window.localSync !== localSync) {
        started.close();
        return;
      }
      server = started;
      localSync.stopPages = started.close;
      useLocalPages();
    })
    .catch((error) => console.warn("Couldn't serve the controller pages:", error.message));

  return localSync;
};
