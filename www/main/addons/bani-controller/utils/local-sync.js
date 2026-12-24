// The Bani Controller over the local network: a phone on the same Wi-Fi
// connects straight to this computer, with no sync server and no internet.
// It has its own PIN, separate from the online code's. The PIN is kept, so it
// is the same every time the app starts, until the user asks for a new one.

import { startPagesServer } from './local-network/pages-server';
import { localData } from './local-data';

const remote = require('@electron/remote');
const fs = require('fs');
const path = require('path');

const { readManifest } = require('./local-network/desktop-pages');

// UDP port phones connect to.
const PORT = 4000;
// TCP ports the Bani Controller page is served on: the first one that is
// free, or any free port when both are taken. Not 6000: browsers refuse to
// open pages on it.
const PAGES_PORTS = [5000, 6001];

// The desktop's key. Its fingerprint is in the local QR code, so it's kept:
// a phone that saved the link can come back.
const certificateFile = () =>
  path.join(remote.app.getPath('userData'), 'local-sync-certificate.json');

// The page phones open from this computer: built into the app from
// sttm-next's code (packaging/build-desktop-pages.js). Each release keeps the
// page it was tested with; the website can't change it.
const bundledPages = () => path.join(remote.app.getAppPath(), 'www', 'desktop-pages');
const pagesDir = () => (readManifest(bundledPages()) ? bundledPages() : null);

const loadCertificate = (lib) => {
  const file = certificateFile();
  try {
    const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (lib.isCertificateUsable(saved)) return saved;
  } catch (error) {
    // none yet, or unreadable: make a new one
  }
  const certificate = lib.createCertificate();
  fs.writeFileSync(file, JSON.stringify(certificate), { mode: 0o600 });
  return certificate;
};

const pinFile = () => path.join(remote.app.getPath('userData'), 'local-sync-pin.json');

const isPinUsable = (pin) => Number.isInteger(pin) && pin >= 1000 && pin <= 9999;

const createPin = () => Math.floor(1000 + Math.random() * 8999);

const savePin = (pin) => {
  try {
    fs.writeFileSync(pinFile(), JSON.stringify({ pin }), { mode: 0o600 });
  } catch (error) {
    // Still usable until the app closes.
    console.warn("Couldn't save the local PIN:", error.message);
  }
  return pin;
};

const loadPin = () => {
  try {
    const { pin } = JSON.parse(fs.readFileSync(pinFile(), 'utf8'));
    if (isPinUsable(pin)) return pin;
  } catch (error) {
    // none yet, or unreadable: make a new one
  }
  return savePin(createPin());
};

const messageListeners = new Set();
const changeListeners = new Set();
const changed = () => changeListeners.forEach((listener) => listener(window.localSync));

/** Calls `listener(localSync)` when its link is ready (the page is being served). */
export const onLocalSyncChange = (listener) => {
  changeListeners.add(listener);
  return () => changeListeners.delete(listener);
};

/** Calls `listener(data, from)` for every message from a local device. */
export const onLocalMessage = (listener) => {
  messageListeners.add(listener);
  return () => messageListeners.delete(listener);
};

/**
 * Replaces the local PIN with a new one and keeps it. A phone that is
 * connected has to enter the new PIN to carry on.
 */
export const changeLocalPin = () => {
  if (!window.localSync) return;
  let pin = createPin();
  while (pin === window.localSync.pin) pin = createPin();
  window.localSync.pin = savePin(pin);
  changed();
};

export const stopLocalSync = () => {
  if (window.localSync) {
    window.localSync.host.close();
    window.localSync.stopPages();
    window.localSync = null;
  }
};

/**
 * Starts listening for local controllers and serving them the Bani Controller
 * page. Throws 'NO_NETWORK' when this computer isn't on a local network.
 */
export const startLocalSync = () => {
  stopLocalSync();
  // eslint-disable-next-line global-require
  const lib = require('./local-network');
  const host = lib.startDirectHost({ port: PORT, certificate: loadCertificate(lib) });
  const [address] = host.addresses();
  if (!address) {
    host.close();
    throw new Error('NO_NETWORK');
  }
  host.on('message', (data, from) => messageListeners.forEach((listener) => listener(data, from)));
  const localSync = {
    host,
    pin: loadPin(),
    // Set once the page is being served. The address to type or share:
    // http://<this computer>:<port>/control
    controllerUrl: null,
    // What the QR code holds: that address, and how to connect back.
    controllerLink: null,
    stopPages: () => {},
  };
  window.localSync = localSync;

  startPagesServer({
    ports: PAGES_PORTS,
    pagesDir,
    // The address the phone reached, which may differ from the one in the QR code.
    linkParams: (localAddress) =>
      lib.directLinkParams({
        ...address,
        host: lib.localAddresses().includes(localAddress) ? localAddress : address.host,
      }),
    data: localData,
  })
    .then((started) => {
      if (window.localSync !== localSync) {
        started.close();
        return;
      }
      localSync.stopPages = started.close;
      if (pagesDir()) {
        localSync.controllerUrl = `http://${address.host}:${started.port}/control`;
        localSync.controllerLink = `${localSync.controllerUrl}#${lib.directLinkParams(address)}`;
      } else {
        // A copy of the app built without the page (npm run build-pages).
        localSync.noPage = true;
      }
      changed();
    })
    .catch((error) => console.warn("Couldn't serve the controller page:", error.message));

  return localSync;
};
