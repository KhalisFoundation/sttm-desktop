// The desktop's certificate for direct sessions. Make it once and keep it
// (e.g. in the app's settings): its fingerprint is in every link and QR code
// the desktop shows, so a new certificate means phones need the new link.
// Making a new one is also how the desktop locks out everyone with an old link.
//
// Built with Node's own crypto: a self-signed ECDSA P-256 certificate is a
// few DER structures, not worth a dependency.
/* eslint-disable no-bitwise -- DER encodes lengths and OIDs bit by bit */
import {
  X509Certificate,
  createPrivateKey,
  generateKeyPairSync,
  randomBytes,
  sign,
} from 'node:crypto';
// --- DER, just what a certificate needs ---
const len = (n) => {
  if (n < 0x80) return Buffer.from([n]);
  const bytes = [];
  for (let v = n; v > 0; v >>= 8) bytes.unshift(v & 0xff);
  return Buffer.from([0x80 | bytes.length, ...bytes]);
};
const tlv = (tag, body) => Buffer.concat([Buffer.from([tag]), len(body.length), body]);
const seq = (...parts) => tlv(0x30, Buffer.concat(parts));
const set = (...parts) => tlv(0x31, Buffer.concat(parts));
const int = (bytes) =>
  tlv(0x02, bytes[0] & 0x80 ? Buffer.concat([Buffer.from([0]), bytes]) : bytes);
const oid = (dotted) => {
  const [a, b, ...rest] = dotted.split('.').map(Number);
  const out = [40 * a + b];
  rest.forEach((n) => {
    const chunk = [n & 0x7f];
    for (let v = n >> 7; v > 0; v >>= 7) chunk.unshift((v & 0x7f) | 0x80);
    out.push(...chunk);
  });
  return tlv(0x06, Buffer.from(out));
};
const time = (date) => {
  const iso = `${date.toISOString().replace(/[-:T]/g, '').slice(0, 14)}Z`; // YYYYMMDDHHMMSSZ
  return date.getUTCFullYear() < 2050
    ? tlv(0x17, Buffer.from(iso.slice(2)))
    : tlv(0x18, Buffer.from(iso));
};
const name = (commonName) => seq(set(seq(oid('2.5.4.3'), tlv(0x0c, Buffer.from(commonName)))));
const pem = (label, der) =>
  `-----BEGIN ${label}-----\n${der
    .toString('base64')
    .match(/.{1,64}/g)
    .join('\n')}\n-----END ${label}-----\n`;
const ECDSA_SHA256 = seq(oid('1.2.840.10045.4.3.2'));
/** A new self-signed ECDSA P-256 certificate, valid for `years` (default 10). */
export function createCertificate({ years = 10 } = {}) {
  const { publicKey, privateKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const notBefore = new Date(Date.now() - 24 * 60 * 60 * 1000);
  const notAfter = new Date(notBefore);
  notAfter.setUTCFullYear(notAfter.getUTCFullYear() + years);
  const serial = randomBytes(8);
  serial[0] &= 0x7f;
  const subject = name('sttm-desktop');
  const tbs = seq(
    tlv(0xa0, int(Buffer.from([2]))), // v3
    int(serial),
    ECDSA_SHA256,
    subject,
    seq(time(notBefore), time(notAfter)),
    subject,
    publicKey.export({ type: 'spki', format: 'der' }),
  );
  const signature = sign('sha256', tbs, privateKey); // DER-encoded ECDSA signature
  const certificate = seq(
    tbs,
    ECDSA_SHA256,
    tlv(0x03, Buffer.concat([Buffer.from([0]), signature])),
  );
  const certPem = pem('CERTIFICATE', certificate);
  // Check it parses before anyone stores it (throws if it doesn't).
  if (!new X509Certificate(certPem).fingerprint256) throw new Error('Unreadable certificate');
  return { certPem, keyPem: privateKey.export({ type: 'pkcs8', format: 'pem' }).toString() };
}
/** Whether a stored certificate and key are usable (parse, match, and not expired). */
export function isCertificateUsable({ certPem, keyPem }, now = new Date()) {
  try {
    const cert = new X509Certificate(certPem);
    return cert.checkPrivateKey(createPrivateKey(keyPem)) && new Date(cert.validTo) > now;
  } catch {
    return false;
  }
}
