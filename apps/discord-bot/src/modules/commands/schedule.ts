import { atMost } from "@/lib/at-most";
import { serialized } from "@/lib/serialized";

/** Looks at one server's commands. Gives back after how many ms to look again, or null when all is done. Never throws. */
export type LookAtCommands = (guildId: string) => Promise<number | null>;

/** Somebody who saves a few things in a row makes one change in Discord. */
const PAUSE_MS = 3_000;

let look: LookAtCommands | null = null;
const waiting = new Map<string, ReturnType<typeof setTimeout>>();
const threeAtOnce = atMost(3);

function lookIn(guildId: string, waitMs: number): void {
  clearTimeout(waiting.get(guildId));
  const timer = setTimeout(() => {
    waiting.delete(guildId);
    void lookNow(guildId);
  }, waitMs);
  timer.unref();
  waiting.set(guildId, timer);
}

async function lookNow(guildId: string): Promise<void> {
  // One after the other for the same server: both would compare with a list the other one is changing.
  const againInMs = await threeAtOnce(() => serialized(`commands:${guildId}`, async () => (look ? look(guildId) : null)));
  // Something changed in the meantime: that comes sooner.
  if (againInMs !== null && !waiting.has(guildId)) lookIn(guildId, againInMs);
}

/**
 * The slash commands of a server may have to change: a switch, its plan or one
 * of its workflows did. Call it as often as you like, nothing is sent when
 * nothing is different. Before the bot is ready it does nothing, because every
 * server gets its turn then.
 */
export function markCommandsDirty(guildId: string): void {
  if (look) lookIn(guildId, PAUSE_MS);
}

/** Starts with all these servers, a few at a time. */
export function startLooking(work: LookAtCommands, guildIds: Iterable<string>): void {
  look = work;
  for (const guildId of guildIds) void lookNow(guildId);
}
