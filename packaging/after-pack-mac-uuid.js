/* eslint-disable no-console, no-bitwise */
// electron-builder afterPack step (macOS only): give the app's main program its own Mach-O UUID.
//
// macOS (15 and later) asks before an app may use the local network, which is how STTM finds
// Chromecasts. macOS uses the main program's UUID to tell apps apart for that permission, and Apple
// says it must be unique (technotes TN3179 and TN3178). Electron's prebuilt program has one fixed
// UUID, so the stable and Experimental apps built on the same Electron version share it.
//
// The UUID is made from the app id and arch only, so it stays the same across updates. With a new one
// per version, macOS blocked the first Chromecast search after each update.
// This runs before code signing, which must come after any change to the program.
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const MH_MAGIC_64 = 0xfeedfacf;
const LC_UUID = 0x1b;
const HEADER_SIZE = 32;

function uuidFor(seed) {
  const bytes = crypto.createHash('sha256').update(seed).digest().subarray(0, 16);
  bytes[6] = (bytes[6] & 0x0f) | 0x50; // version 5 (made from a name)
  bytes[8] = (bytes[8] & 0x3f) | 0x80; // RFC 4122 variant
  return bytes;
}

// Returns the offset of the 16 UUID bytes in a single-architecture 64-bit Mach-O file
function uuidOffset(buf) {
  if (buf.length < HEADER_SIZE || buf.readUInt32LE(0) !== MH_MAGIC_64) {
    throw new Error('mac-uuid: the main program is not a single-architecture 64-bit Mach-O file');
  }
  const commands = buf.readUInt32LE(16);
  let offset = HEADER_SIZE;
  for (let i = 0; i < commands; i += 1) {
    const size = buf.readUInt32LE(offset + 4);
    if (buf.readUInt32LE(offset) === LC_UUID) return offset + 8;
    if (size < 8) break;
    offset += size;
  }
  throw new Error('mac-uuid: the main program has no LC_UUID');
}

function setUuid(file, seed) {
  const buf = fs.readFileSync(file);
  const at = uuidOffset(buf);
  const before = buf.subarray(at, at + 16).toString('hex');
  uuidFor(seed).copy(buf, at);
  fs.writeFileSync(file, buf); // keeps the file's mode (executable)
  return { before, after: buf.subarray(at, at + 16).toString('hex') };
}

exports.default = async function afterPack(context) {
  if (context.electronPlatformName !== 'darwin') return;
  const { appInfo } = context.packager;
  const name = appInfo.productFilename;
  const program = path.join(context.appOutDir, `${name}.app`, 'Contents', 'MacOS', name);
  const { before, after } = setUuid(program, `${appInfo.id}|${context.arch}`);
  console.log(`  • mac-uuid: ${appInfo.id} ${before} -> ${after}`);
};
