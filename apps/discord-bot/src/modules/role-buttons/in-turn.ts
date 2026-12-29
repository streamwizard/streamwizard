import type { GuildMember } from "discord.js";
import { TtlCache } from "@repo/ttl-cache";
import { serialized } from "@/lib/serialized";

/** How long what Discord sent along with a press can be from before our own last change. */
const STALE_MS = 10_000;

const justChanged = new TtlCache<true>({ ttlMs: STALE_MS, maxEntries: 20_000 });

/**
 * Does what one person asked for after whatever they asked for before it, so
 * the last one wins. `work` gets the roles they have at that moment: the ones
 * Discord sent along are from when they pressed, which can be before the last
 * change was done.
 */
export function inTurn<T>(member: GuildMember, work: (roleIds: ReadonlySet<string>) => Promise<T>): Promise<T> {
  const { guild, id } = member;
  const person = `${guild.id}:${id}`;
  return serialized(`own-roles:${person}`, async () => {
    const now = justChanged.get(person) ? await guild.members.fetch({ user: id, force: true }) : member;
    try {
      return await work(new Set(now.roles.cache.keys()));
    } finally {
      justChanged.set(person, true);
    }
  });
}
