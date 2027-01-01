import type { Guild, GuildMember } from "discord.js";
import { BotRefusalError } from "@/http/server-route";
import type { MessageChannel } from "@/lib/channel-checks";
import { findBotMember, findMember } from "@/lib/find-member";

// What the dashboard says when a message can't be tried out, for the
// messages about one member and the birthdays.

const inWords = new Intl.ListFormat("en");

const CHANNEL_GONE = "That channel is gone, or it isn't a text channel. Pick another one and save it.";

/** The bot can't post in the channel that is chosen. */
export function refuseTestPlace({ problem, missing }: { problem: string; missing?: string[] }): BotRefusalError {
  if (problem === "channel_gone") return new BotRefusalError("channel", CHANNEL_GONE);
  // Of a channel the bot can't see, Discord hides which permissions it has.
  return new BotRefusalError("channel", `The bot can't post in that channel. Give it ${missing?.length ? inWords.format(missing) : "View Channel"} there.`);
}

/** Discord didn't take the message. */
export function refuseTestPost(problem: "channel_gone" | "missing_permission" | "message_refused", channel: MessageChannel): BotRefusalError {
  if (problem === "channel_gone") return new BotRefusalError("channel", CHANNEL_GONE);
  if (problem === "missing_permission") {
    return new BotRefusalError("channel", `Discord doesn't let the bot post in #${channel.name}. Check its permissions there.`);
  }
  return new BotRefusalError("design", "Discord doesn't take this message as it is. Check its texts, links and images, then save it again.");
}

/** Who a test is about. When they aren't in the server any more, it is the bot itself. */
export const whoToTestWith = async (guild: Guild, memberId: string | null): Promise<GuildMember> =>
  (memberId && (await findMember(guild, memberId))) || findBotMember(guild);
