import { randomUUID } from "node:crypto";
import type { Guild } from "discord.js";
import { discordNonce } from "@repo/discord-api/nonce";
import type { BuiltMessage } from "@repo/discord-message";
import { reportError } from "@repo/sentry";
import { BuiltMessageError, BuiltMessageSendError, publishBuiltMessage, type BuiltMessageChannel, type ExtraActionRow } from "@/lib/built-message";
import type { MessageChannel } from "@/lib/channel-checks";
import { deletePosts } from "@/modules/messages/delete-posts";
import { fillMessage } from "@/modules/messages/fill-message";
import { bannerBaseOf, readMessageFacts } from "@/modules/messages/message-facts";
import { checkPostChannel, findOldChannel } from "@/modules/messages/post-channel";
import { refuse, type Refused } from "@/modules/messages/refusal";
import { sendOnce } from "@/modules/messages/send-once";
import { postProblem } from "@/modules/welcome/post-place";

// Puts something a streamer designed in a channel of their server, or takes it
// away. The caller keeps the row: it reads it first and saves what comes back.

/** Where the row says it is now. */
export interface PostedAt {
  channel_id: string | null;
  message_ids: string[];
}

interface Subject {
  guild: Guild;
  /** What the refusals call it. */
  what: "message" | "panel";
  postedAt: PostedAt;
}

export interface PostDesignInput extends Subject {
  /** The account the server belongs to. */
  userId: string;
  channelId: string;
  design: BuiltMessage;
  /** Rows under the design that aren't part of it. */
  extraRows?: ExtraActionRow[];
}

/**
 * `posted` is what is in Discord now. Save it, also with a refusal: then a part
 * is there, and the next try goes on from it. Or it couldn't move, and the old
 * one is where it was. Or all of it is there (`isWhole`), and an old one too.
 */
export type PostDesignResult =
  | { posted: { channel: MessageChannel; messageIds: string[]; isWhole: boolean }; refused: Refused | null }
  | { posted: null; refused: Refused };

const NO_ANSWER = refuse("other", "Discord didn't answer. Try again in a minute.");

/** Posts the design in the channel, or changes what is already there. In another channel, the old one goes once the new one is there. */
export async function postDesign({ guild, what, postedAt, userId, channelId, design, extraRows }: PostDesignInput): Promise<PostDesignResult> {
  const channels = await findChannels({ guild, what, postedAt }, channelId, design).catch((error: unknown) => {
    reportError(error, `discord-bot ${what}: find channel`, { guildId: guild.id });
    return null;
  });
  if (!channels) return { refused: NO_ANSWER, posted: null };
  if ("error" in channels) return { refused: refuse("channel", channels.error), posted: null };

  const { channel, before } = channels;
  const attempt = randomUUID();
  const old = before?.id === channel.id ? watchDeletes(channel) : null;
  const elsewhere = before && !old && postedAt.message_ids.length > 0 ? { channel: before, messageIds: postedAt.message_ids } : null;
  try {
    const { messageIds } = await publishBuiltMessage({
      channel: sendOnce(channel, (index) => discordNonce("post-design", attempt, String(index))),
      message: fillMessage(design, await readMessageFacts(guild, userId)),
      values: {},
      previous: old && { channel: old.channel, messageIds: postedAt.message_ids },
      extraRows,
      allowedUploadBase: bannerBaseOf(guild.id),
    });
    const left = elsewhere ? (await deletePosts(elsewhere.channel, elsewhere.messageIds)).left : (old?.left ?? []);
    const refused = left.length > 0 ? refuse("partly_sent", explainLeftover(what, channel.name, (before ?? channel).name)) : null;
    return { refused, posted: { channel, messageIds, isWhole: true } };
  } catch (error) {
    if (error instanceof BuiltMessageError) return { refused: refuse("design", error.message), posted: null };
    if (!(error instanceof BuiltMessageSendError)) throw error;
    if (elsewhere) return stayThere(explainFailure(error.cause, what, guild.id, false), channel, error.messageIds, elsewhere);
    // What stayed of the old one comes first, so that the next try finds all of it.
    const messageIds = [...(old?.left ?? []), ...error.messageIds];
    return { refused: explainFailure(error.cause, what, guild.id, messageIds.length > 0), posted: { channel, messageIds, isWhole: false } };
  }
}

/** The channel, for publishBuiltMessage(). That deletes what it can of the old post, and this remembers what stayed. */
function watchDeletes(channel: MessageChannel): { channel: BuiltMessageChannel; left: string[] } {
  const left: string[] = [];
  return {
    left,
    channel: {
      id: channel.id,
      send: (payload) => channel.send(payload),
      messages: {
        edit: (messageId, payload) => channel.messages.edit(messageId, payload),
        fetch: (messageId) => channel.messages.fetch(messageId),
        delete: async (messageId) => {
          left.push(...(await deletePosts(channel, [messageId])).left);
        },
      },
    },
  };
}

/** The new one didn't get to its channel whole. The old one still works, so what there is of the new one goes. */
async function stayThere(
  refused: Refused,
  channel: MessageChannel,
  sent: string[],
  old: { channel: MessageChannel; messageIds: string[] },
): Promise<PostDesignResult> {
  const { left } = await deletePosts(channel, sent);
  const where = [
    `Nothing changed in #${old.channel.name}.`,
    ...(left.length > 0 ? [`A part of the new one is in #${channel.name}. Delete that part yourself in Discord.`] : []),
  ];
  return { refused: refuse(refused.code, [refused.error, ...where].join(" ")), posted: { ...old, isWhole: false } };
}

// Nothing knows about the old one after this, so only a person can still take it away.
const explainLeftover = (what: Subject["what"], channelName: string, oldName: string): string =>
  `The ${what} is in #${channelName} now, but the bot couldn't delete the old one in #${oldName}. Delete that one yourself in Discord.`;

/** Where it goes, and where it is now. Throws when Discord didn't say: guessing would leave the old one behind. */
async function findChannels(
  { guild, what, postedAt: { channel_id: old } }: Subject,
  wanted: string,
  design: BuiltMessage,
): Promise<{ error: string } | { channel: MessageChannel; before: MessageChannel | null }> {
  const target = await checkPostChannel(guild, wanted, design);
  if ("problem" in target) return target;
  if (old === null) return { ...target, before: null };
  const before = old === wanted ? target.channel : await findOldChannel(guild, old);
  return before === "hidden" ? { error: explainHidden(what) } : { ...target, before };
}

/** Discord stopped partway, or before anything was posted. */
function explainFailure(cause: unknown, what: Subject["what"], guildId: string, isPartThere: boolean): Refused {
  const problem = postProblem(cause);
  if (problem === "channel_gone") return refuse("channel", "That channel is gone. Pick another one.");
  if (problem === "missing_permission") {
    return refuse("channel", "Discord doesn't let the bot post in that channel. Check its permissions there, then try again.");
  }
  reportError(cause, `discord-bot ${what}: publish`, { guildId });
  if (problem === "message_refused") {
    return refuse("design", `Discord didn't take this ${what}. Check its links, images and emoji, then try again.`);
  }
  return isPartThere
    ? refuse("partly_sent", `Discord only took a part of the ${what}. Try again, and the bot finishes it.`)
    : refuse("other", `The ${what} didn't get through. Check the channel, then try again.`);
}

const explainHidden = (what: Subject["what"]): string =>
  `The bot can't get into the channel this ${what} is in. Give it View Channel there, then try again.`;

/** Takes it out of Discord. Null when it is gone, also when somebody else already deleted it. */
export async function takeDownDesign({ guild, what, postedAt }: Subject): Promise<Refused | null> {
  const error = await deleteAll(guild, postedAt).catch((failure: unknown) => failure);
  if (!error) return null;
  if (error === "hidden" || postProblem(error) === "missing_permission") return refuse("channel", explainHidden(what));
  reportError(error, `discord-bot ${what}: delete`, { guildId: guild.id });
  return NO_ANSWER;
}

/** Null when nothing of it is left, else why something is. */
async function deleteAll(guild: Guild, { channel_id, message_ids }: PostedAt): Promise<unknown> {
  const channel = channel_id === null ? null : await findOldChannel(guild, channel_id);
  if (channel === null || channel === "hidden") return channel;
  return (await deletePosts(channel, message_ids)).error;
}
