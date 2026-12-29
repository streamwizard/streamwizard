import {
  GuildMemberFlags,
  type Channel,
  type GuildMember,
  type Message,
  type MessageReaction,
  type PartialGuildMember,
  type PartialMessageReaction,
  type PartialUser,
  type User,
} from "discord.js";
import { readServerAccess } from "@/modules/servers/access";
import { activity } from "./counter";
import { hasMemberNumbers, memberIsGone } from "./departed";
import { reportAnalyticsError } from "./report";
import { countsAsMessage, EMOJI_MAX, traitsOf } from "./traits";
import { countedUnder, countsHere, countsPeople } from "./where";

// What the listeners in src/events hand over. The text of a message is never looked at.

/** Who joined less than this ago and leaves didn't find what they came for. */
const EARLY_MS = 7 * 86_400_000;

/** Adds one to the channel something happened in, when that counts, and then what else there is to it. A failure costs one message, and never the other listeners. */
async function countIn(channel: Channel, userId: string, what: "messages" | "reactions", alsoCount: (guildId: string) => void): Promise<void> {
  if (channel.isDMBased()) return;
  const { guildId } = channel;
  try {
    const access = await readServerAccess(guildId);
    const under = countsHere(access) && (await countedUnder(channel, access));
    if (!under) return;
    activity.add(guildId, under, what);
    if (countsPeople(access)) activity.addPerson(guildId, userId, what);
    alsoCount(guildId);
  } catch (error) {
    reportAnalyticsError(error, guildId);
  }
}

export async function countMessage(message: Message): Promise<void> {
  if (!countsAsMessage(message)) return;
  await countIn(message.channel, message.author.id, "messages", (guildId) => traitsOf(message, message.channel.isThread()).forEach((trait) => activity.addNumber(guildId, trait)));
}

export async function countReaction({ message, emoji }: MessageReaction | PartialMessageReaction, user: User | PartialUser): Promise<void> {
  if (user.bot) return;
  // One that was deleted in the meantime has no name.
  const written = emoji.name ? emoji.toString() : "";
  await countIn(message.channel, user.id, "reactions", (guildId) => {
    if (written && written.length <= EMOJI_MAX) activity.addEmoji(guildId, written);
  });
}

/** Bots don't count, and a guest in a voice channel isn't a member. */
export async function countMember({ guild, user, flags, joinedTimestamp }: GuildMember | PartialGuildMember, what: "joins" | "leaves"): Promise<void> {
  if (user.bot || flags.has(GuildMemberFlags.IsGuest)) return;
  const access = await readServerAccess(guild.id);
  if (what === "leaves" && hasMemberNumbers(access)) memberIsGone(guild.id, user.id);
  if (!countsHere(access)) return;
  activity.addNumber(guild.id, what);
  // Only known of who the bot saw coming in.
  if (what === "leaves" && joinedTimestamp !== null && Date.now() - joinedTimestamp < EARLY_MS) activity.addNumber(guild.id, "left_early");
}
