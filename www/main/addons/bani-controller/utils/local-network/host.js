// The desktop's side of a direct session: it listens on the local network
// and phones connect to it with no server in between. Node only (Electron's
// main process): needs the optional `node-datachannel` package.
//
import { X509Certificate } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { networkInterfaces, tmpdir } from 'node:os';
import { join } from 'node:path';
import nodeDataChannel from 'node-datachannel';
import { Emitter } from './emitter';
import { normalizeFingerprint } from './link';
import {
  DIRECT_BYE,
  DIRECT_CHANNEL,
  DIRECT_CLOSE,
  DIRECT_MAX_MESSAGE_BYTES,
  NAME_UFRAG_PREFIX,
  UFRAG_PREFIX,
  browserOffer,
} from './sdp';
import { NAME_CERTIFICATE } from './name-certificate';

// The desktop's screen messages are kept for devices that join later.
const isScreenMessage = (m) =>
  !!m && m.host === 'sttm-desktop' && ['shabad', 'bani', 'ceremony'].includes(m.type);
/** The desktop's private IPv4 addresses (the ones phones on the same Wi-Fi can reach). */
export function localAddresses() {
  const addresses = Object.values(networkInterfaces())
    .flat()
    .filter((i) => i && i.family === 'IPv4' && !i.internal)
    .map((i) => i.address);
  const isPrivate = (a) => /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(a);
  // Home and Gurdwara Wi-Fi is usually 192.168.x or 10.x; 172.x is more often a VM or Docker network.
  const preferred = ['192.168.', '10.'];
  const rank = (a) => {
    const index = preferred.findIndex((prefix) => a.startsWith(prefix));
    return index === -1 ? preferred.length : index;
  };
  return addresses.filter(isPrivate).sort((a, b) => rank(a) - rank(b));
}
class Host extends Emitter {
  constructor({ port = 4000, certificate, maxPeers = 500 }) {
    super();
    this.status = 'connected';
    this.endReason = undefined;
    this.peers = new Map();
    this.screen = undefined;
    this.port = port;
    const fingerprint = normalizeFingerprint(
      new X509Certificate(certificate.certPem).fingerprint256,
    );
    if (!fingerprint) throw new Error('Unreadable certificate');
    this.fingerprint = fingerprint;
    // node-datachannel reads the certificate from files.
    this.dir = mkdtempSync(join(tmpdir(), 'sttm-direct-'));
    const certFile = join(this.dir, 'cert.pem');
    const keyFile = join(this.dir, 'key.pem');
    writeFileSync(certFile, certificate.certPem, { mode: 0o600 });
    writeFileSync(keyFile, certificate.keyPem, { mode: 0o600 });
    // Connections by typed name use the certificate every desktop shares.
    const nameCertFile = join(this.dir, 'name-cert.pem');
    const nameKeyFile = join(this.dir, 'name-key.pem');
    writeFileSync(nameCertFile, NAME_CERTIFICATE.certPem, { mode: 0o600 });
    writeFileSync(nameKeyFile, NAME_CERTIFICATE.keyPem, { mode: 0o600 });
    // Kept on `this`: a listener nothing refers to gets garbage-collected and stops listening.
    this.listener = new nodeDataChannel.IceUdpMuxListener(port);
    this.listener.onUnhandledStunRequest(({ ufrag, localUfrag, host, port: peerPort }) => {
      // The STUN username is "ourUfrag:theirUfrag"; a direct browser sets both the same.
      const id = localUfrag || ufrag;
      const byName = id?.startsWith(NAME_UFRAG_PREFIX);
      if (
        !(byName || id?.startsWith(UFRAG_PREFIX)) ||
        this.peers.has(id) ||
        this.status === 'ended'
      )
        return;
      if (this.peers.size >= maxPeers) return;
      if (byName) this.accept(id, host, peerPort, nameCertFile, nameKeyFile);
      else this.accept(id, host, peerPort, certFile, keyFile);
    });
  }

  accept(id, host, peerPort, certFile, keyFile) {
    const pc = new nodeDataChannel.PeerConnection(`sttm-${id.slice(-6)}`, {
      iceServers: [],
      enableIceUdpMux: true,
      disableAutoNegotiation: true,
      portRangeBegin: this.port,
      portRangeEnd: this.port,
      disableFingerprintVerification: true,
      certificatePemFile: certFile,
      keyPemFile: keyFile,
      maxMessageSize: DIRECT_MAX_MESSAGE_BYTES,
    });
    const dc = pc.createDataChannel(DIRECT_CHANNEL.label, {
      negotiated: true,
      id: DIRECT_CHANNEL.id,
    });
    this.peers.set(id, { pc, dc, address: host });
    const drop = () => {
      if (this.peers.get(id)?.pc !== pc) return;
      this.peers.delete(id);
      try {
        pc.close();
      } catch {
        // already closed
      }
    };
    pc.onStateChange((state) => {
      if (state === 'failed' || state === 'disconnected' || state === 'closed') drop();
    });
    dc.onOpen(() => {
      // Late joiners get the current screen, as the online server does.
      if (this.screen) dc.sendMessage(this.screen);
      this.emit('peer', id);
    });
    dc.onClosed(drop);
    dc.onMessage((data) => {
      if (typeof data !== 'string' || data.length > DIRECT_MAX_MESSAGE_BYTES) return;
      let message;
      try {
        message = JSON.parse(data);
      } catch {
        return;
      }
      if (message?.type === DIRECT_BYE.type) {
        drop();
        return;
      }
      this.emit('message', message, id);
    });
    try {
      pc.setRemoteDescription(browserOffer(host, peerPort, id), 'offer');
      pc.setLocalDescription('answer', { iceUfrag: id, icePwd: id });
    } catch {
      drop();
    }
  }

  get peerCount() {
    return this.peers.size;
  }

  /** The network address a connected device has, which outlasts its reconnects. */
  addressOf(id) {
    return this.peers.get(id)?.address;
  }

  addresses() {
    return localAddresses().map((host) => ({
      host,
      port: this.port,
      fingerprint: this.fingerprint,
    }));
  }

  /**
   * To one device (`to`), or to every connected device. Unlike online, the
   * desktop's own messages don't come back to it, and devices only hear the
   * desktop: a controller's PIN never reaches viewers.
   */
  send(message, to) {
    if (this.status === 'ended') return false;
    const text = JSON.stringify(message);
    if (!to && isScreenMessage(message)) this.screen = text;
    const targets = to ? [this.peers.get(to)].filter(Boolean) : [...this.peers.values()];
    targets.forEach((peer) => {
      try {
        if (peer.dc.isOpen()) peer.dc.sendMessage(text);
      } catch {
        // That device is going; its state change removes it.
      }
    });
    return true;
  }

  /** Ends the session for every device and stops listening. */
  close() {
    if (this.status === 'ended') return;
    this.peers.forEach(({ pc, dc }) => {
      try {
        if (dc.isOpen()) dc.sendMessage(JSON.stringify(DIRECT_CLOSE));
        pc.close();
      } catch {
        // already closed
      }
    });
    this.peers.clear();
    this.listener.stop();
    rmSync(this.dir, { recursive: true, force: true });
    this.status = 'ended';
    this.endReason = 'closed';
    this.emit('status', 'ended', 'closed');
    this.removeAllListeners();
  }
}
/** Starts listening for phones on the local network. */
export function startDirectHost(options) {
  return new Host(options);
}
