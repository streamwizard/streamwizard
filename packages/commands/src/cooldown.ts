import { TtlCache } from "@repo/ttl-cache";
import type { Command } from "./schema";

const MAX_COOLDOWNS = 50_000;

/** How long commands stay quiet after they were used. In memory, so each bot counts its own platform. */
export function createCooldowns(now?: () => number) {
  const quiet = new TtlCache<symbol>({ ttlMs: 0, maxEntries: MAX_COOLDOWNS, now });

  const keysOf = ({ id, cooldown }: Command, personId: string) =>
    [
      { key: id, seconds: cooldown.globalSeconds },
      { key: `${id}:${personId}`, seconds: cooldown.userSeconds },
    ].filter(({ seconds }) => seconds > 0);

  return {
    /**
     * Null when the command has to stay quiet. Otherwise its cooldown starts,
     * and this gives it back when the person got nothing after all.
     */
    take(command: Command, personId: string): (() => void) | null {
      const keys = keysOf(command, personId);
      if (keys.some(({ key }) => quiet.get(key))) return null;
      const use = Symbol();
      for (const { key, seconds } of keys) quiet.set(key, use, { ttlMs: seconds * 1000 });
      return () => {
        // It may have run out, and be the one of somebody else by now.
        for (const { key } of keys) if (quiet.get(key) === use) quiet.delete(key);
      };
    },
  };
}
