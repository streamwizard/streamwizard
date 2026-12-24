import { DiscordRateLimitError, DiscordUnknownGuildError } from "@repo/discord-api";

/** An error to do nothing about, for a job that comes back: the bot was just removed from the server, or Discord wants us to wait. */
export const canWait = (error: unknown): boolean =>
  error instanceof DiscordUnknownGuildError || error instanceof DiscordRateLimitError;
