// The Bani Controller page, kept in the app so phones on this computer's
// Wi-Fi can open it from here with no internet. It is built
// from sttm-next's own code at the commit the app pins
// (packaging/build-desktop-pages.js), with manifest.json listing every file
// and its SHA-256.

const fs = require('fs');
const path = require('path');

const MANIFEST = 'manifest.json';
// Only plain relative paths, so a bad manifest can't point outside the folder.
const isSafePath = (file) =>
  /^[A-Za-z0-9_\-.][A-Za-z0-9_\-./]*$/.test(file) && !file.split('/').includes('..');

const isManifest = (manifest) =>
  !!manifest &&
  typeof manifest.version === 'string' &&
  !!manifest.files &&
  typeof manifest.files === 'object' &&
  'control.html' in manifest.files &&
  Object.entries(manifest.files).every(
    ([file, hash]) => isSafePath(file) && /^[0-9a-f]{64}$/.test(hash),
  );

/** The pages' manifest in `dir`, or null when there's no usable copy there. */
function readManifest(dir) {
  try {
    const manifest = JSON.parse(fs.readFileSync(path.join(dir, MANIFEST), 'utf8'));
    return isManifest(manifest) ? manifest : null;
  } catch (error) {
    return null;
  }
}

module.exports = { readManifest, isSafePath };
