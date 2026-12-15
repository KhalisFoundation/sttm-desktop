// A direct session's address: where the desktop listens on the local network
// and the fingerprint of its key. Phones get it from the desktop's QR code or
// link, after `#`, so it never leaves the phone (no server sees it).
//
//   https://www.sikhitothemax.org/sync#lan=192.168.1.20:4000&fp=E118F6…A5E8
const IPV4 = /^(25[0-5]|2[0-4]\d|1?\d?\d)(\.(25[0-5]|2[0-4]\d|1?\d?\d)){3}$/;
/** 64 uppercase hex digits, or null when it isn't a SHA-256 fingerprint. */
export function normalizeFingerprint(fingerprint) {
  const hex = fingerprint.replace(/:/g, '').toUpperCase();
  return /^[0-9A-F]{64}$/.test(hex) ? hex : null;
}
/** "AA:BB:…" as WebRTC's SDP writes it. */
export const fingerprintForSdp = (fingerprint) =>
  (normalizeFingerprint(fingerprint) ?? '').match(/../g)?.join(':') ?? '';
/** The part after `#`: `lan=<host>:<port>&fp=<hex>`. */
export function directLinkParams({ host, port, fingerprint }) {
  const fp = normalizeFingerprint(fingerprint);
  if (!IPV4.test(host) || !Number.isInteger(port) || port < 1 || port > 65535 || !fp) {
    throw new Error('Not a direct address');
  }
  return `lan=${host}:${port}&fp=${fp}`;
}
/** A link to a page with the direct address after `#`. */
export const directLink = (pageUrl, address) =>
  `${pageUrl.replace(/#.*$/, '')}#${directLinkParams(address)}`;
/**
 * The direct address in a link, its `#…` part or `location.hash`, or null
 * when there isn't a valid one.
 */
export function parseDirectLink(linkOrHash) {
  const hash = linkOrHash.includes('#')
    ? linkOrHash.slice(linkOrHash.indexOf('#') + 1)
    : linkOrHash;
  const params = new URLSearchParams(hash);
  const lan = params.get('lan');
  const fingerprint = normalizeFingerprint(params.get('fp') ?? '');
  const match = lan?.match(/^([\d.]+):(\d{1,5})$/);
  if (!match || !fingerprint) return null;
  const [, host = '', portText = ''] = match;
  const port = Number(portText);
  if (!IPV4.test(host) || port < 1 || port > 65535) return null;
  return { host, port, fingerprint };
}
