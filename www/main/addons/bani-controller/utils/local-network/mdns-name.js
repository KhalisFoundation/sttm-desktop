// Announces this computer as "<name>.local" on the Wi-Fi (multicast DNS), so a
// phone can reach local sync by typing a short name instead of scanning a QR
// code. Answers only A queries for that one name; everything else on the
// mDNS port (Chromecast discovery, the OS's own responder) is left alone.
import dgram from 'node:dgram';
import dnsPacket from 'dns-packet';

const MDNS_ADDRESS = '224.0.0.251';
const MDNS_PORT = 5353;
const TTL_SECONDS = 120;

/**
 * @param {{ name: string, addresses: () => string[] }} options
 *   name: the full name, e.g. "sttm-k7p2.local"; addresses: this computer's current local IPv4s
 * @returns {{ close: () => void }}
 */
export function announceName({ name, addresses }) {
  const wanted = name.toLowerCase();
  const socket = dgram.createSocket({ type: 'udp4', reuseAddr: true });
  let closed = false;

  const answer = (unicastTo) => {
    // Only the best address (the Wi-Fi one, as in the QR code): phones
    // can't reach Docker or VM networks, and resolvers just take the first.
    const ips = addresses().slice(0, 1);
    if (!ips.length) return;
    const packet = dnsPacket.encode({
      type: 'response',
      flags: dnsPacket.AUTHORITATIVE_ANSWER,
      answers: ips.map((data) => ({
        name,
        type: 'A',
        class: 'IN',
        flush: true,
        ttl: TTL_SECONDS,
        data,
      })),
    });
    if (unicastTo) socket.send(packet, unicastTo.port, unicastTo.address);
    socket.send(packet, MDNS_PORT, MDNS_ADDRESS);
  };

  socket.on('message', (buffer, from) => {
    let message;
    try {
      message = dnsPacket.decode(buffer);
    } catch {
      return;
    }
    if (message.type !== 'query') return;
    const asked = (message.questions || []).some(
      (q) => (q.type === 'A' || q.type === 'ANY') && q.name.toLowerCase() === wanted,
    );
    if (!asked) return;
    // A one-shot resolver (e.g. a browser) asks from a port other than 5353 and wants a direct reply.
    answer(from.port !== MDNS_PORT ? from : null);
  });
  socket.on('error', () => {});
  socket.bind(MDNS_PORT, () => {
    try {
      socket.setMulticastTTL(255);
      socket.setMulticastLoopback(true);
      addresses().forEach((ip) => {
        try {
          socket.addMembership(MDNS_ADDRESS, ip);
        } catch {
          // already a member on this interface
        }
      });
      // Tell the network straight away, so stale caches pick up the address.
      answer(null);
    } catch {
      // no network yet: queries still get answered once one appears
    }
  });

  return {
    close() {
      if (closed) return;
      closed = true;
      try {
        socket.close();
      } catch {
        // already closed
      }
    },
  };
}
