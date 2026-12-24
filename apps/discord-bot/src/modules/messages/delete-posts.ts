import { DiscordAPIError, RESTJSONErrorCodes } from "discord.js";
import type { MessageChannel } from "@/lib/channel-checks";

const GONE = new Set<unknown>([RESTJSONErrorCodes.UnknownMessage, RESTJSONErrorCodes.UnknownChannel]);

/**
 * Takes messages of the bot out of a channel. One that somebody already
 * deleted is fine. Gives back the ones that are still there, with the error
 * of the last one.
 */
export async function deletePosts(channel: MessageChannel, messageIds: readonly string[]): Promise<{ left: string[]; error: unknown }> {
  const left: string[] = [];
  let failure: unknown = null;
  for (const messageId of messageIds) {
    try {
      await channel.messages.delete(messageId);
    } catch (error) {
      if (error instanceof DiscordAPIError && GONE.has(error.code)) continue;
      left.push(messageId);
      failure = error;
    }
  }
  return { left, error: failure };
}
