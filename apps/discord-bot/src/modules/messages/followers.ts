import { ChannelType, DiscordAPIError, MessageFlags, RESTJSONErrorCodes } from "discord.js";
import type { MessageChannel } from "@/lib/channel-checks";

export interface AtFollowers {
  /** Servers that follow the channel have at least one of the messages. */
  areThere: boolean;
  /** The ones that Discord says they have. */
  published: string[];
  /** Somebody deleted one of the messages. */
  isIncomplete: boolean;
}

/**
 * Which of these messages the servers that follow the channel have. Discord
 * decides, not the setting of today: a person can publish a message too, and
 * the switch can be off by now. `expected` is for when it doesn't say, for
 * example without Read Message History.
 */
export async function readFollowers(channel: MessageChannel, messageIds: readonly string[], expected: boolean): Promise<AtFollowers> {
  if (channel.type !== ChannelType.GuildAnnouncement) return { areThere: false, published: [], isIncomplete: false };
  const answers = await Promise.all(messageIds.map((id) => readMessage(channel, id)));
  const areThere = answers.includes("published") || (expected && answers.includes("unknown"));
  return { areThere, published: messageIds.filter((_, i) => answers[i] === "published"), isIncomplete: answers.includes("gone") };
}

async function readMessage(channel: MessageChannel, messageId: string): Promise<"published" | "not_published" | "gone" | "unknown"> {
  try {
    const message = await channel.messages.fetch({ message: messageId, force: true });
    return message.flags.has(MessageFlags.Crossposted) ? "published" : "not_published";
  } catch (error) {
    return error instanceof DiscordAPIError && error.code === RESTJSONErrorCodes.UnknownMessage ? "gone" : "unknown";
  }
}
