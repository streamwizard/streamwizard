import { randomUUID } from "node:crypto";
import type { GuildMember } from "discord.js";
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

/**
 * The channel as publishBuiltMessage sees it, with what is special about a welcome:
 *
 * - The member is pinged once, by the first message that names them. Discord
 *   notifies nobody for a name inside an embed, and shows it as a number to
 *   whoever doesn't know the member yet, so that message also gets their name
 *   on a line of its own.
 * - Every message has a nonce made of this join. During a deploy two copies of
 *   the bot hear about the same join, and Discord gives the second one the
 *   message that is already there.
 */
function welcomeChannel(channel: MessageChannel, member: GuildMember, isTest: boolean): BuiltMessageChannel {
  const mention = `<@${member.id}>`;
  // A test isn't about a join, and every one of them is a new message.
  const moment = isTest ? randomUUID() : String(member.joinedTimestamp);
  let named = false;
  let sent = 0;
  return {
    id: channel.id,
    messages: channel.messages,
    send(payload) {
      const first =
        !named && JSON.stringify("embeds" in payload ? payload.embeds : payload.components).includes(mention);
      named ||= first;
      return channel.send({
        ...payload,
        ...(first && "embeds" in payload && { content: mention }),
        allowedMentions: { parse: [], users: first && !isTest ? [member.id] : [] },
        nonce: discordNonce("welcome", member.guild.id, member.id, moment, String(sent++)),
        enforceNonce: true,
      });
    },
  };
}

/**
 * Posts the welcome message for one member. Gives null when it is there, or
 * what the streamer has to put right. Throws when Discord gave no usable
 * answer. A test looks the same but notifies nobody, and can be sent again. When
 * something in the message is wrong, a test throws that BuiltMessageError:
 * somebody is waiting to hear what it is.
 */
export async function postWelcome(
  channel: MessageChannel,
  member: GuildMember,
  message: BuiltMessage,
  { isTest = false }: { isTest?: boolean } = {},
): Promise<"channel_gone" | "missing_permission" | "message_refused" | null> {
  const access = await getServerAccess(member.guild.id);
  const filled = resolveWelcome(message, {
    userId: member.id,
    userName: member.displayName,
    accountName: member.user.username,
    accountCreated: member.user.createdTimestamp,
    serverName: member.guild.name,
    memberCount: member.guild.memberCount,
  });
  try {
    await publishBuiltMessage({
      channel: welcomeChannel(channel, member, isTest),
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
