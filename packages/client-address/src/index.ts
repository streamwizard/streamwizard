import { BlockList, isIP } from "node:net";
import { CLOUDFLARE_RANGES } from "./cloudflare-ranges";

/** Loopback and private networks: our proxy, a tunnel, another container, local development. */
const PRIVATE_RANGES = ["10.0.0.0/8", "172.16.0.0/12", "192.168.0.0/16", "127.0.0.0/8", "::1/128", "fc00::/7", "fe80::/10"] as const;

function addressSet(ranges: readonly string[]): BlockList {
  const set = new BlockList();
  for (const range of ranges) {
    const [network, prefix] = range.split("/") as [string, string];
    set.addSubnet(network, Number(prefix), isIP(network) === 6 ? "ipv6" : "ipv4");
  }
  return set;
}

const ownNetwork = addressSet(PRIVATE_RANGES);
const cloudflare = addressSet(CLOUDFLARE_RANGES);

const isIn = (set: BlockList, address: string): boolean => set.check(address, isIP(address) === 6 ? "ipv6" : "ipv4");

/** The last entry of X-Forwarded-For: the one the nearest proxy wrote. */
function forwardedBy(headers: Headers): string | null {
  const last = headers.get("x-forwarded-for")?.split(",").at(-1)?.trim() ?? "";
  return isIP(last) ? last : null;
}

/**
 * The address a request came from, for rate limits and lockouts.
 *
 * `peer` is the address on the other end of the socket. In production and on
 * staging that is Traefik, on our own network. Traefik puts the address it was
 * connected from in X-Forwarded-For, whatever the request said there. So with a
 * peer on our own network the caller is that address; with any other peer it is
 * the peer itself.
 *
 * Behind Cloudflare the caller is then one of Cloudflare's servers, shared by
 * many visitors, and the visitor is in CF-Connecting-IP, which Cloudflare always
 * sets itself. The header counts only there, and from our own network (a
 * Cloudflare Tunnel, another container). From any other address it is ignored.
 *
 * Without a proxy (local development, calls between containers) this is the
 * socket's address, and "unknown" for a request that came over no socket.
 */
export function clientAddress(headers: Headers, peer: string | null | undefined): string {
  const caller = peer && isIn(ownNetwork, peer) ? (forwardedBy(headers) ?? peer) : peer;
  if (!caller || isIn(cloudflare, caller) || isIn(ownNetwork, caller)) {
    return headers.get("cf-connecting-ip")?.trim() || caller || "unknown";
  }
  return caller;
}

/**
 * The same in a Next.js app, which doesn't tell a page or route who is on the
 * other end of the socket. It doesn't need to: Traefik has put that address in
 * X-Forwarded-For, and without a proxy Next puts it there itself.
 */
export function nextClientAddress(headers: Headers): string {
  return clientAddress(headers, "127.0.0.1");
}
