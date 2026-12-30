import dns from 'node:dns';
import { BlockList, isIP, type LookupFunction } from 'node:net';

// Ranges a monitor must never be able to reach: loopback, private networks,
// link-local (including the 169.254.169.254 cloud metadata service), carrier-grade
// NAT, documentation, multicast and reserved space. See ADR 0003.
const blocked = new BlockList();
const V4: [string, number][] = [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['172.16.0.0', 12],
  ['192.0.0.0', 24],
  ['192.0.2.0', 24],
  ['192.168.0.0', 16],
  ['198.18.0.0', 15],
  ['198.51.100.0', 24],
  ['203.0.113.0', 24],
  ['224.0.0.0', 4],
  ['240.0.0.0', 4],
];
const V6: [string, number][] = [
  ['::', 128],
  ['::1', 128],
  ['64:ff9b::', 96],
  ['100::', 64],
  ['2001:db8::', 32],
  ['2002::', 16],
  ['fc00::', 7],
  ['fe80::', 10],
  ['ff00::', 8],
];
for (const [net, prefix] of V4) blocked.addSubnet(net, prefix, 'ipv4');
for (const [net, prefix] of V6) blocked.addSubnet(net, prefix, 'ipv6');

/** The WHATWG URL parser gives every IPv6 address one canonical spelling. */
function canonicalV6(address: string): string | null {
  try {
    return new URL(`http://[${address}]`).hostname.slice(1, -1);
  } catch {
    return null;
  }
}

/** True only for an IP literal that is safe to connect to. Anything unparseable is refused. */
export function isPublicAddress(address: string): boolean {
  const family = isIP(address);
  if (family === 4) return !blocked.check(address, 'ipv4');
  if (family !== 6) return false;

  const canonical = canonicalV6(address);
  if (!canonical) return false;
  // IPv4-mapped (::ffff:7f00:1 is 127.0.0.1): judge the embedded IPv4 address instead.
  const mapped = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(canonical);
  if (mapped) {
    const high = parseInt(mapped[1]!, 16);
    const low = parseInt(mapped[2]!, 16);
    return isPublicAddress(`${high >> 8}.${high & 255}.${low >> 8}.${low & 255}`);
  }
  return !blocked.check(canonical, 'ipv6');
}

/**
 * Why a host may not be monitored, or null if it may. Used when a monitor is
 * saved (for a clear message) and again before every check (for IP literals,
 * which skip DNS and so skip the lookup guard).
 */
export function hostProblem(host: string, allowPrivate: boolean): string | null {
  if (allowPrivate) return null;
  const bare = host.toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, ''); // "localhost." is the same name
  if (bare === 'localhost' || bare.endsWith('.localhost')) return 'localhost cannot be monitored';
  if (isIP(bare) && !isPublicAddress(bare)) {
    return 'Private, loopback and link-local addresses cannot be monitored';
  }
  return null;
}

type LookupCallback = (
  error: NodeJS.ErrnoException | null,
  address?: string | dns.LookupAddress[],
  family?: number,
) => void;

/**
 * A DNS lookup that refuses to hand back private addresses. The check happens
 * on the addresses the socket will actually connect to, so a hostname that
 * resolves to 10.0.0.5 (or flips there after validation, "DNS rebinding") is stopped.
 */
export function guardedLookup(allowPrivate: boolean): LookupFunction {
  const lookup = (hostname: string, options: dns.LookupOptions, callback: LookupCallback): void => {
    dns.lookup(hostname, options, (error, address, family) => {
      if (error) return callback(error);
      const addresses = Array.isArray(address) ? address.map((a) => a.address) : [address];
      if (!allowPrivate && addresses.some((a) => !isPublicAddress(a))) {
        return callback(
          Object.assign(new Error(`${hostname} resolves to a private or reserved address, so it was not contacted`), {
            code: 'EBLOCKED',
          }),
        );
      }
      if (Array.isArray(address)) callback(null, address);
      else callback(null, address, family);
    });
  };
  return lookup as LookupFunction;
}
