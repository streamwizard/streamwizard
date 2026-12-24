import type { Guild } from "discord.js";
import type { BuiltMessage } from "@repo/discord-message";
import type { MessageChannel } from "@/lib/channel-checks";
import { neededFor } from "@/modules/welcome/greeting";
import { findPostPlace, POST_PERMISSIONS } from "@/modules/welcome/post-place";

const inWords = new Intl.ListFormat("en");

export type PostChannel =
  | { channel: MessageChannel }
  /** `error` tells the streamer what to do about it. */
  | { problem: "channel_gone" | "missing_permission"; error: string };

/** The channel to post this message in, or why the bot can't post it there. Throws when Discord doesn't say. */
export async function checkPostChannel(guild: Guild, channelId: string, message: BuiltMessage): Promise<PostChannel> {
  // Without its own member the bot can't tell what it may do, which isn't the same as nothing.
  if (!guild.members.me) throw new Error("The bot doesn't know its own roles in this server");

  const needed = neededFor(message);
  const place = await findPostPlace(guild, channelId, needed);
  if ("channel" in place) return place;
  if (place.problem === "channel_gone") {
    return { problem: place.problem, error: "That channel is gone, or it isn't a text channel. Pick another one." };
  }
  // Of a channel the bot can't see, Discord also hides the name and the other permissions.
  const isHidden = place.name === null || place.missing.includes(POST_PERMISSIONS.view[1]);
  const error = isHidden
    ? `The bot can't see that channel. Give it ${inWords.format(needed.map((name) => POST_PERMISSIONS[name][1]))} there.`
    : `The bot can't post this in #${place.name}. Give it ${inWords.format(place.missing)} there.`;
  return { problem: place.problem, error };
}

/** The channel an earlier post is in. Null when it is gone: then the post is too. Throws when Discord doesn't say. */
export async function findOldChannel(guild: Guild, channelId: string): Promise<MessageChannel | null> {
  const place = await findPostPlace(guild, channelId, []);
  return "channel" in place ? place.channel : null;
}
