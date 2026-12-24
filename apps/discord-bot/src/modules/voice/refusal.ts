import { DiscordAPIError, RateLimitError, RESTJSONErrorCodes, type RateLimitData } from "discord.js";
import type { VoiceProblem } from "./problems";

/** How long Discord's rate limit takes, whichever of its limits it is. */
export const limitWaitMs = ({ retryAfter, sublimitTimeout, timeToReset }: Pick<RateLimitData, "retryAfter" | "sublimitTimeout" | "timeToReset">): number =>
  Math.max(retryAfter, sublimitTimeout, timeToReset);

/** After Discord said no, the lobby makes no channels for this long: the next person who joins would get the same answer. */
export const REST_MS = 60_000;

export interface Refusal {
  /** What the streamer can do something about. Null: nothing, it is an error of ours or of Discord. */
  problem: VoiceProblem | null;
  /** How long to leave Discord alone. 0: the next join may try again. */
  restMs: number;
}

const MISSING_RIGHTS = new Set<number | string>([RESTJSONErrorCodes.MissingPermissions, RESTJSONErrorCodes.MissingAccess]);

export const isMissingRight = (error: unknown): boolean => error instanceof DiscordAPIError && MISSING_RIGHTS.has(error.code);

/** Discord's own name for the reason, somewhere in a refused form. */
const says = (error: DiscordAPIError, reason: string): boolean => JSON.stringify(error.rawError).includes(reason);

function problemIn(error: DiscordAPIError): VoiceProblem | null {
  if (isMissingRight(error)) {
    return {
      code: "missing_permission",
      detail: "Discord doesn't let the bot make a channel here or move people into it. Check the bot's role and the settings of the category and the lobby.",
    };
  }
  if (error.code === RESTJSONErrorCodes.MaximumNumberOfGuildChannelsReached) {
    return { code: "server_full", detail: "Discord allows no more channels in your server. Remove some first." };
  }
  if (says(error, "CHANNEL_PARENT_MAX_CHANNELS")) {
    return { code: "category_full", detail: "Discord allows no more channels in this category. Remove some, or pick another one." };
  }
  if (says(error, "CHANNEL_PARENT_INVALID")) {
    return { code: "category_missing", detail: "The category was deleted in Discord. Pick another one." };
  }
  return null;
}

/** What to make of a channel that couldn't be made, or that nobody could be moved into. */
export function readRefusal(error: unknown): Refusal {
  if (error instanceof RateLimitError) {
    return {
      problem: { code: "slowed_down", detail: "Discord lets the bot make only so many channels in a while. It goes on by itself." },
      restMs: Math.max(limitWaitMs(error), REST_MS),
    };
  }
  // Discord is having trouble: that says nothing about the next try.
  if (!(error instanceof DiscordAPIError) || error.status >= 500) return { problem: null, restMs: 0 };
  return { problem: problemIn(error), restMs: REST_MS };
}
