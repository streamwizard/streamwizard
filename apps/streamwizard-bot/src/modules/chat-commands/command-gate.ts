import { TtlCache } from "@repo/ttl-cache";

/**
 * A command answers once per channel in this time, whoever asks. Long enough
 * that a chat repeating "!discord" gets one reply, short enough that nobody
 * waits for the next one.
 */
const COMMAND_COOLDOWN_MS = 5 * 1000;

/**
 * Twitch can deliver a chat message more than once (after a reconnect, for
 * example) and asks receivers to ignore ids they have seen. Ten minutes is
 * the age past which it tells receivers to drop a notification anyway.
 */
const SEEN_MESSAGE_TTL_MS = 10 * 60 * 1000;

// Only messages that matched an enabled command get here, so these are far
// above what a busy day needs. Past them the oldest entry goes first.
const MAX_COOLDOWNS = 20_000;
const MAX_SEEN_MESSAGES = 50_000;

/**
 * Decides whether a matched chat command gets its reply: each chat message is
 * answered at most once, and each command at most once per cooldown in a
 * channel. In memory and per process, like every `TtlCache`.
 */
export function createCommandGate(options: { cooldownMs?: number; seenTtlMs?: number; now?: () => number } = {}) {
  const seen = new TtlCache<true>({
    ttlMs: options.seenTtlMs ?? SEEN_MESSAGE_TTL_MS,
    maxEntries: MAX_SEEN_MESSAGES,
    now: options.now,
  });
  const coolingDown = new TtlCache<true>({
    ttlMs: options.cooldownMs ?? COMMAND_COOLDOWN_MS,
    maxEntries: MAX_COOLDOWNS,
    now: options.now,
  });

  return {
    /**
     * True when the command should run now. A message counts as seen from its
     * first call, also when the cooldown turned it away, so a later copy of it
     * never gets a late reply.
     */
    allow(channelId: string, commandId: string, messageId: string): boolean {
      if (seen.get(messageId)) return false;
      seen.set(messageId, true);

      const key = `${channelId}:${commandId}`;
      if (coolingDown.get(key)) return false;
      coolingDown.set(key, true);
      return true;
    },
  };
}
