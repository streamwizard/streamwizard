import { reportError } from "@repo/sentry";
import { env } from "@/lib/env";
import { isMissingRight } from "./refusal";

/**
 * For work on a channel that is already there. A permission the bot misses in a
 * streamer's server is theirs to give, and their dashboard already says which
 * one, so it isn't an error of ours.
 */
export function reportVoiceError(error: unknown, area: string, extra: { guildId: string; channelId?: string | null }): void {
  if (extra.guildId !== env.DISCORD_GUILD_ID && isMissingRight(error)) return;
  reportError(error, area, extra);
}
