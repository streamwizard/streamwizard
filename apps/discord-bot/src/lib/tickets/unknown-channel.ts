import { DiscordAPIError, RESTJSONErrorCodes } from "discord.js";

/** Whether Discord answered that the channel doesn't exist (anymore), as opposed to not answering properly. */
export const isUnknownChannel = (error: unknown): boolean =>
  error instanceof DiscordAPIError && error.code === RESTJSONErrorCodes.UnknownChannel;
