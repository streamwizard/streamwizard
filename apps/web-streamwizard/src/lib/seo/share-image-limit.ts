import "server-only";
import { headers } from "next/headers";
import { createWindowLimit } from "@repo/ttl-cache/window-limit";

/**
 * Drawing a share image takes about 25 ms of processor time. Browsers never ask
 * for one: only link previews and search engines do, one per link. 60 a minute
 * is a chat full of links, and at most 3% of one core per address.
 */
const drewTooMany = createWindowLimit({ limit: 60, windowMs: 60_000, maxEntries: 10_000 });

/**
 * The answer for an address that asked for too many share images, or null to
 * draw. For the images that are drawn per request; the others are made at build.
 * Without Cloudflare's address, as in local development, nothing is limited.
 */
export async function refuseShareImage(): Promise<Response | null> {
  const address = (await headers()).get("cf-connecting-ip")?.trim();
  if (!address || !drewTooMany(address)) return null;
  return new Response("Too many share images at once", {
    status: 429,
    headers: { "Retry-After": "60", "Cache-Control": "no-store" },
  });
}
