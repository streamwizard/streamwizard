import { randomUUID } from "node:crypto";
import type { GuildMember, PartialGuildMember } from "discord.js";
import { discordNonce } from "@repo/discord-api/nonce";
import type { BuiltMessage } from "@repo/discord-message";
import { resolveWelcome } from "@repo/discord-message/welcome";
import {
  BuiltMessageError,
  BuiltMessageSendError,
  publishBuiltMessage,
  type BuiltMessageChannel,
} from "@/lib/built-message";
import type { MessageChannel } from "@/lib/channel-checks";
import { mediaBaseOf, PICTURE, serverPictures } from "@/modules/messages/message-facts";
import { getServerAccess } from "@/modules/servers/access";
import type { MemberPost } from "./member-post";
import { nextText } from "./next-text";
import { postProblem, type POST_PERMISSIONS } from "./post-place";

/** What the bot needs in the channel for this message. */
export function neededFor(message: BuiltMessage): (keyof typeof POST_PERMISSIONS)[] {
  const has = (type: BuiltMessage["elements"][number]["type"]) =>
    message.elements.some((element) => element.type === type);
  return [
    "view",
    "send",
    ...(has("embed") ? (["embeds"] as const) : []),
    ...(has("banner") ? (["files"] as const) : []),
  ];
}

const SAME_LEAVE_MS = 60_000;

/**
 * What makes one leave different from the next. The minute, and not when they
 * joined: a copy of the bot that just started doesn't know that. Who came back
 * less than a minute ago can leave twice in one, so then it is when they joined.
 */
function leaveMoment(leftAt: number, joinedAt: number | null): number {
  return joinedAt !== null && leftAt - joinedAt < SAME_LEAVE_MS ? joinedAt : Math.round(leftAt / SAME_LEAVE_MS);
}

interface PostOptions extends Pick<MemberPost, "feature" | "texts"> {
  isTest?: boolean;
  /** When they left. */
  leftAt?: number;
}

/**
 * The channel as publishBuiltMessage sees it, with what is special about a
 * message about one member:
 *
 * - Whoever joined or boosts is pinged once, by the first message that names them. Discord
 *   notifies nobody for a name inside an embed, and shows it as a number to
 *   whoever doesn't know the member yet, so that message also gets their name
 *   on a line of its own.
 * - Whoever left is never pinged.
 * - Every message has a nonce made of the time they joined, or of leaveMoment.
 *   Of a boost it is the same each time: Discord only looks a few minutes back.
 *   During a deploy two copies of the bot hear about the same join or leave, and
 *   Discord gives the second one the message that is already there.
 */
function memberChannel(
  channel: MessageChannel,
  member: GuildMember | PartialGuildMember,
  { feature, isTest, leftAt }: Omit<PostOptions, "texts">,
): BuiltMessageChannel {
  const mention = `<@${member.id}>`;
  // A test isn't about a real one, and every one of them is a new message.
  const moment = isTest ? randomUUID() : feature === "boost" ? "" : String(leftAt ? leaveMoment(leftAt, member.joinedTimestamp) : member.joinedTimestamp);
  let named = false;
  let sent = 0;
  return {
    id: channel.id,
    messages: channel.messages,
    send(payload) {
      const first =
        feature !== "leave" && !named && JSON.stringify("embeds" in payload ? payload.embeds : payload.components).includes(mention);
      named ||= first;
      return channel.send({
        ...payload,
        ...(first && "embeds" in payload && { content: mention }),
        allowedMentions: { parse: [], users: first && !isTest ? [member.id] : [] },
        nonce: discordNonce(feature, member.guild.id, member.id, moment, String(sent++)),
        enforceNonce: true,
      });
    },
  };
}

/**
 * Posts the message about one member. Gives null when it is there, or
 * what the streamer has to put right. Throws when Discord gave no usable
 * answer. A test looks the same but notifies nobody, and can be sent again. When
 * something in the message is wrong, a test throws that BuiltMessageError:
 * somebody is waiting to hear what it is.
 */
export async function postAboutMember(
  channel: MessageChannel,
  member: GuildMember | PartialGuildMember,
  message: BuiltMessage,
  { feature, texts, isTest = false, leftAt }: PostOptions,
): Promise<"channel_gone" | "missing_permission" | "message_refused" | null> {
  const access = await getServerAccess(member.guild.id);
  const filled = resolveWelcome(nextText(`${feature}:${member.guild.id}`, message, texts), {
    userId: member.id,
    userName: member.displayName,
    accountName: member.user.username,
    accountCreated: member.user.createdTimestamp,
    serverName: member.guild.name,
    memberCount: member.guild.memberCount,
    // Right after the first boost it can still say none.
    boostCount: Math.max(1, member.guild.premiumSubscriptionCount ?? 0),
  });
  try {
    await publishBuiltMessage({
      channel: memberChannel(channel, member, { feature, isTest, leftAt }),
      message: filled,
      values: {},
      pictures: { ...serverPictures(member.guild), member: member.displayAvatarURL(PICTURE) },
      allowedUploadBase: "server" in access ? mediaBaseOf(access.server.server.user_id) : undefined,
    });
    return null;
  } catch (error) {
    if (error instanceof BuiltMessageError) {
      if (isTest) throw error;
      return "message_refused";
    }
    const cause = error instanceof BuiltMessageSendError ? error.cause : error;
    const problem = postProblem(cause);
    if (!problem) throw cause;
    return problem;
  }
}
