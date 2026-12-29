import { TtlCache } from "@repo/ttl-cache";
import type { TriggerType } from "./live-triggers";

// One person pressing over and over, or a crowd that comes in at once. The
// engine has a limit of its own on how many workflows a server starts, and it
// is lower: this only keeps the queue and the database out of it.

const MINUTE_MS = 60_000;

/** Counts per key. False once there were `max` in the last minute. */
function atMostPerMinute(max: number) {
  const counted = new TtlCache<{ times: number }>({ ttlMs: MINUTE_MS, maxEntries: 20_000 });
  return {
    reset: () => counted.clear(),
    allows(key: string): boolean {
      const window = counted.get(key) ?? { times: 0 };
      if (window.times >= max) return false;
      if (window.times === 0) counted.set(key, window);
      window.times++;
      return true;
    },
  };
}

const perPerson = atMostPerMinute(20);
const perServer = atMostPerMinute(300);

/** Whether somebody may use one more command, or button of a workflow. */
export const personMay = (guildId: string, userId: string): boolean => perPerson.allows(`${guildId}:${userId}`);

/** Whether one more event of this kind may come from a server. Counted per kind, so a crowd that joins doesn't stop the buttons. */
export const serverMay = (guildId: string, type: TriggerType | "chat_command" | "queue"): boolean => perServer.allows(`${guildId}:${type}`);

/** For tests. */
export function resetLimits(): void {
  perPerson.reset();
  perServer.reset();
}
