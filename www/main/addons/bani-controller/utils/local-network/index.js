// The desktop's side of local network sync: phones on the same Wi-Fi connect
// straight to this computer over WebRTC, with no sync server in between. The
// QR code / link carries this computer's address and certificate fingerprint.
export { startDirectHost, localAddresses } from './host';
export { createCertificate, isCertificateUsable } from './certificate';
export { directLink, directLinkParams, parseDirectLink } from './link';
