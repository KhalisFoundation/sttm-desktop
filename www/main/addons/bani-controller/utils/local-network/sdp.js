// Connecting with no signaling server (the "WebRTC Direct" technique libp2p
// uses): the browser knows the desktop's address and certificate
// fingerprint from the link, so it writes the desktop's answer itself. It
// picks its own ICE credentials (the same value as username and password)
// and puts them in its offer; the desktop reads them from the browser's first
// STUN request and writes the browser's offer itself.
import { fingerprintForSdp } from './link';
/** Prefix of every direct session's ICE ufrag: tells the desktop which protocol version is calling. */
export const UFRAG_PREFIX = 'sttm+v1+';
/** Phones that only know the desktop's name (no QR code) use this prefix and the shared certificate. */
export const NAME_UFRAG_PREFIX = 'sttm+v1n+';
/** A data channel both sides open without negotiating it. */
export const DIRECT_CHANNEL = { label: 'sync', id: 0 };
/** Biggest message either side accepts, in bytes. */
export const DIRECT_MAX_MESSAGE_BYTES = 256 * 1024;
/** A new random ICE ufrag (also used as the password, so 22+ characters). */
export function makeUfrag(random = (b) => crypto.getRandomValues(b)) {
  const bytes = random(new Uint8Array(16));
  return UFRAG_PREFIX + Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}
/** The browser's offer, with its ICE credentials replaced by `ufrag`. */
export const mungeOffer = (sdp, ufrag) =>
  sdp
    .replace(/^a=ice-ufrag:.*$/m, `a=ice-ufrag:${ufrag}`)
    .replace(/^a=ice-pwd:.*$/m, `a=ice-pwd:${ufrag}`);
const lines = (parts) => [...parts, ''].join('\r\n');
/** The desktop's answer, as the browser writes it. */
export const desktopAnswer = (host, port, fingerprint, ufrag) =>
  lines([
    'v=0',
    `o=- 0 0 IN IP4 ${host}`,
    's=-',
    `c=IN IP4 ${host}`,
    't=0 0',
    'a=ice-lite',
    `m=application ${port} UDP/DTLS/SCTP webrtc-datachannel`,
    'a=mid:0',
    'a=setup:passive',
    `a=ice-ufrag:${ufrag}`,
    `a=ice-pwd:${ufrag}`,
    `a=fingerprint:sha-256 ${fingerprintForSdp(fingerprint)}`,
    'a=sctp-port:5000',
    `a=max-message-size:${DIRECT_MAX_MESSAGE_BYTES}`,
    `a=candidate:1 1 UDP 2130706431 ${host} ${port} typ host`,
    'a=end-of-candidates',
  ]);
/**
 * The browser's offer, as the desktop writes it. The browser's DTLS
 * fingerprint isn't known, so the desktop doesn't check it: the controller
 * PIN does that job.
 */
export const browserOffer = (host, port, ufrag) =>
  lines([
    'v=0',
    `o=- 0 0 IN IP4 ${host}`,
    's=-',
    `c=IN IP4 ${host}`,
    't=0 0',
    'm=application 9 UDP/DTLS/SCTP webrtc-datachannel',
    'a=mid:0',
    'a=setup:active',
    `a=ice-ufrag:${ufrag}`,
    `a=ice-pwd:${ufrag}`,
    `a=fingerprint:sha-256 ${Array(32).fill('00').join(':')}`,
    'a=sctp-port:5000',
    `a=max-message-size:${DIRECT_MAX_MESSAGE_BYTES}`,
    `a=candidate:1 1 UDP 2130706431 ${host} ${port} typ host`,
    'a=end-of-candidates',
  ]);
/** Sent by the desktop when it ends a direct session (the 'close' event online). */
export const DIRECT_CLOSE = { type: 'direct-close' };
/** Sent by a device leaving, so the desktop frees its slot at once (not after WebRTC's ~30 s timeout). */
export const DIRECT_BYE = { type: 'direct-bye' };
