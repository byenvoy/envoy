import dns from "node:dns";
import net from "node:net";

/**
 * Guards for fetching user-supplied URLs. Without them, anyone who can add a
 * page to a knowledge base could make our servers read internal services.
 *
 * The rule is enforced when a connection is opened (`guardedLookup` +
 * `assertAllowedHost`), so it also covers redirects and hostnames that change
 * address between the check and the connection. `assertPublicUrl` is an early
 * check for clear error messages, not the enforcement point.
 */

export class BlockedAddressError extends Error {
  constructor() {
    // Same text whether the name doesn't resolve or resolves internally, so
    // the message can't be used to map a private network.
    super("URL must point to a public website");
    this.name = "BlockedAddressError";
  }
}

const nonPublic = new net.BlockList();
for (const [address, prefix] of [
  ["0.0.0.0", 8],
  ["10.0.0.0", 8],
  ["100.64.0.0", 10], // carrier-grade NAT
  ["127.0.0.0", 8],
  ["169.254.0.0", 16], // link-local, cloud metadata
  ["172.16.0.0", 12],
  ["192.0.0.0", 24],
  ["192.0.2.0", 24],
  ["192.88.99.0", 24],
  ["192.168.0.0", 16],
  ["198.18.0.0", 15],
  ["198.51.100.0", 24],
  ["203.0.113.0", 24],
  ["224.0.0.0", 4], // multicast
  ["240.0.0.0", 4],
] as const) {
  nonPublic.addSubnet(address, prefix, "ipv4");
}
for (const [address, prefix] of [
  ["2001::", 23], // includes Teredo
  ["2001:db8::", 32],
  ["2002::", 16], // 6to4, embeds an IPv4 address
  ["3fff::", 20],
] as const) {
  nonPublic.addSubnet(address, prefix, "ipv6");
}

// Only 2000::/3 is globally routable. Everything else (loopback, private,
// link-local, IPv4-mapped, NAT64) is refused.
const globalIpv6 = new net.BlockList();
globalIpv6.addSubnet("2000::", 3, "ipv6");

export type AddressPolicy = (address: string) => boolean;

export const isPublicAddress: AddressPolicy = (address) => {
  switch (net.isIP(address)) {
    case 4:
      return !nonPublic.check(address, "ipv4");
    case 6:
      return globalIpv6.check(address, "ipv6") && !nonPublic.check(address, "ipv6");
    default:
      return false;
  }
};

function stripBrackets(host: string): string {
  return host.startsWith("[") && host.endsWith("]") ? host.slice(1, -1) : host;
}

/** Check IP-literal hosts. Node skips `lookup` for these. */
export function assertAllowedHost(
  host: string,
  isAllowed: AddressPolicy = isPublicAddress
): void {
  const bare = stripBrackets(host);
  if (net.isIP(bare) && !isAllowed(bare)) throw new BlockedAddressError();
}

/**
 * A `lookup` for net/tls/http that refuses a hostname if any of its addresses
 * is disallowed. The socket connects to the addresses checked here.
 */
export function guardedLookup(
  isAllowed: AddressPolicy = isPublicAddress
): net.LookupFunction {
  return (hostname, options, callback) => {
    dns.lookup(hostname, { ...options, all: true }, (err, addresses) => {
      if (err) return callback(err, "", 0);
      if (addresses.length === 0 || !addresses.every((a) => isAllowed(a.address))) {
        return callback(new BlockedAddressError(), "", 0);
      }
      if (options.all) return callback(null, addresses);
      callback(null, addresses[0].address, addresses[0].family);
    });
  };
}

/** Syntax-only check: http(s), and not an internal IP or localhost. */
export function parseCrawlUrl(input: string): URL | null {
  let url: URL;
  try {
    url = new URL(input);
    assertAllowedHost(url.hostname);
  } catch {
    return null;
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return null;
  const host = url.hostname.replace(/\.$/, "");
  if (!host || host === "localhost" || host.endsWith(".localhost")) return null;
  return url;
}

/** Full check including DNS. Throws BlockedAddressError if not public. */
export async function assertPublicUrl(input: string): Promise<URL> {
  const url = parseCrawlUrl(input);
  if (!url) throw new BlockedAddressError();

  const host = stripBrackets(url.hostname);
  if (net.isIP(host)) return url;

  const addresses = await dns.promises.lookup(host, { all: true }).catch(() => []);
  if (addresses.length === 0 || !addresses.every((a) => isPublicAddress(a.address))) {
    throw new BlockedAddressError();
  }
  return url;
}
