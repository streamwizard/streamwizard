import { TtlCache } from "@repo/ttl-cache";
import type { Command } from "./schema";

const MAX_COOLDOWNS = 50_000;

/** How long commands stay quiet after they were used. In memory, so each bot counts its own platform. */
export function createCooldowns(now?: () => number) {
  const quiet = new TtlCache<true>({ ttlMs: 0, maxEntries: MAX_COOLDOWNS, now });

  const keysOf = ({ id, cooldown }: Command, personId: string) =>
    [
      { key: id, seconds: cooldown.globalSeconds },
      { key: `${id}:${personId}`, seconds: cooldown.userSeconds },
    ].filter(({ seconds }) => seconds > 0);

  return {
    /** True when the command may answer now, and then its cooldown starts. */
    take(command: Command, personId: string): boolean {
      const keys = keysOf(command, personId);
      if (keys.some(({ key }) => quiet.get(key))) return false;
      for (const { key, seconds } of keys) quiet.set(key, true, { ttlMs: seconds * 1000 });
      return true;
    },
  };
}
