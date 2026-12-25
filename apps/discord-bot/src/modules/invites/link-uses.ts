import type { InviteDetails } from "@repo/supabase/queries/discord/servers/invites";

/** One link as Discord lists it. `vanity`: the server's own address, which Discord counts apart. */
export type Link = InviteDetails & { vanity?: boolean };
export type Links = ReadonlyMap<string, Link>;

/** What went up between two looks at a server's links. */
export interface LinkUses {
  /** Uses per link, as the counts say it. */
  seen: Map<string, number>;
  /**
   * Links that are gone, with the uses they had left. Discord takes a link off
   * the list at its last use, so this is most likely what happened, but nobody
   * says so: it only counts when it makes the numbers add up.
   */
  usedUp: Map<string, number>;
}

/** Our clock and Discord's can differ by a bit. */
const CLOCK_SLACK_MS = 5000;

/** The uses this link had left when it went off the list, or 0 when something else explains that it is gone. */
function usesLeft(link: Link, answeredAt: number, tellsLastUse: (channelId: string) => boolean): number {
  if (!link.maxUses) return 0;
  if (link.expiresAt !== null && Date.parse(link.expiresAt) <= answeredAt + CLOCK_SLACK_MS) return 0;
  if (link.channelId === null || !tellsLastUse(link.channelId)) return 0;
  return Math.max(link.maxUses - link.uses, 0);
}

/** It was there already when the list before was asked for, so that list left it out. */
const wasLeftOut = (link: Link, listedAt: number): boolean =>
  link.createdAt !== null && Date.parse(link.createdAt) < listedAt - CLOCK_SLACK_MS;

/**
 * Compares two complete lists of a server's links. `listedAt` is when the first
 * of them was asked for.
 *
 * `tellsLastUse` is whether a link of this channel that went off the list was
 * most likely used up. Not when the channel is gone, for example: its links go
 * with it.
 */
export function usesBetween(
  before: Links,
  after: Links,
  { listedAt, answeredAt, tellsLastUse }: { listedAt: number; answeredAt: number; tellsLastUse: (channelId: string) => boolean },
): LinkUses {
  const seen = new Map<string, number>();
  const usedUp = new Map<string, number>();

  for (const [code, link] of after) {
    const known = before.get(code);
    // A link that wasn't on the list before is new, so all its uses are too. Not
    // so for the server's own address, or a link that is older than that list:
    // those can come back with an old count.
    if (!known && (link.vanity || wasLeftOut(link, listedAt))) continue;
    const uses = link.uses - (known?.uses ?? 0);
    if (uses > 0) seen.set(code, uses);
  }
  for (const [code, link] of before) {
    if (after.has(code)) continue;
    const uses = usesLeft(link, answeredAt, tellsLastUse);
    if (uses > 0) usedUp.set(code, uses);
  }
  return { seen, usedUp };
}
