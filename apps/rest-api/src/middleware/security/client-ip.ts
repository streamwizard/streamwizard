// middleware/security/client-ip.ts
import type { Context } from "hono";
import { getConnInfo } from "hono/bun";
import { clientAddress } from "@repo/client-address";

/** The socket's address, or null when no Bun.serve is behind the request (tests, app.request). */
function peerAddress(c: Context): string | null {
  try {
    return getConnInfo(c).remote.address ?? null;
  } catch {
    return null;
  }
}

/** The client's IP, for lockouts, allowlists and security logs. Which header counts when is decided in @repo/client-address. */
export function clientIp(c: Context): string {
  return clientAddress(c.req.raw.headers, peerAddress(c));
}
