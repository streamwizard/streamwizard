import { randomUUID } from "node:crypto";
import type { Guild } from "discord.js";
import { discordNonce } from "@repo/discord-api/nonce";
import type { BuiltMessage } from "@repo/discord-message";
import { reportError } from "@repo/sentry";
import { BuiltMessageError, BuiltMessageSendError, CantEditError, publishBuiltMessage, type ExtraActionRow, type PublishBuiltMessageInput } from "@/lib/built-message";
import type { MessageChannel } from "@/lib/channel-checks";
import { deletePosts } from "@/modules/messages/delete-posts";
import { fillMessage } from "@/modules/messages/fill-message";
import { readFollowers } from "@/modules/messages/followers";
import { mediaBaseOf, readMessageFacts, serverPictures } from "@/modules/messages/message-facts";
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
  /**
   * For what can go to the servers that follow the channel: whether it should
   * be there. Discord knows better, so this is for when it doesn't say.
   */
  sentToFollowers?: boolean;
}

/**
 * `posted` is what is in Discord now. Save it, also with a refusal: then a part
 * is there, and the next try replaces it. Or the new one didn't get through, and
 * the old one is where it was. Or all of it is there (`isWhole`), and an old one too.
 * `atFollowers`: the messages the servers that follow the channel already have.
 */
export type PostDesignResult =
  | { posted: { channel: MessageChannel; messageIds: string[]; isWhole: boolean; atFollowers?: string[] }; refused: Refused | null }
  | { posted: null; refused: Refused };

const NO_ANSWER = refuse("other", "Discord didn't answer. Try again in a minute.");

/** What the new one takes the place of. */
interface OldPost {
  channel: MessageChannel;
  messageIds: string[];
}

/**
 * Posts the design in the channel. What was there before goes once the new one
 * is there, and isn't edited: Discord writes "(edited)" under a message that
 * was. The price is that it moves to the bottom of the channel, without its
 * reactions and its pin. Only a message that servers follow is edited where it
 * stands, when it can be: they lose their copy when the old one goes.
 */
export async function postDesign(input: PostDesignInput): Promise<PostDesignResult> {
  const { guild, what, postedAt, userId, channelId, design, extraRows, sentToFollowers } = input;
  const channels = await findChannels({ guild, what, postedAt }, channelId, design).catch((error: unknown) => {
    reportError(error, `discord-bot ${what}: find channel`, { guildId: guild.id });
    return null;
  });
  if (!channels) return { refused: NO_ANSWER, posted: null };
  if ("error" in channels) return { refused: refuse("channel", channels.error), posted: null };

  const { channel, before } = channels;
  const attempt = randomUUID();
  const old: OldPost | null = before && postedAt.message_ids.length > 0 ? { channel: before, messageIds: postedAt.message_ids } : null;
  try {
    const message = {
      channel: sendOnce(channel, (index) => discordNonce("post-design", attempt, String(index))),
      message: fillMessage(design, await readMessageFacts(guild, userId)),
      values: {},
      extraRows,
      pictures: serverPictures(guild),
      allowedUploadBase: mediaBaseOf(userId),
    };
    const edited = old && sentToFollowers !== undefined ? await editForFollowers(message, old, channel, sentToFollowers) : null;
    if (edited && "failure" in edited) {
      // All that was there still is, so the next try goes on with it.
      const { messageIds, cause, done } = edited.failure;
      return { refused: explainHalfEdit(explainFailure(cause, what, guild.id, done > 0), channel, done), posted: { channel, messageIds, isWhole: false } };
    }
    const { messageIds } = edited ?? (await publishBuiltMessage(message));
    const atFollowers = edited?.atFollowers ?? [];
    const left = old ? (await deletePosts(old.channel, old.messageIds.filter((id) => !messageIds.includes(id)))).left : [];
    if (!old || left.length === 0) return { refused: null, posted: { channel, messageIds, isWhole: true, atFollowers } };
    const moved = old.channel.id !== channel.id;
    const refused = refuse("partly_sent", moved ? explainLeftover(what, channel.name, old.channel.name) : explainTwice(what, channel.name));
    // In the same channel the row can remember the old one too, and the next try deletes it. First,
    // because isPosted() looks at the last one.
    return { refused, posted: { channel, messageIds: moved ? messageIds : [...left, ...messageIds], isWhole: true, atFollowers } };
  } catch (error) {
    if (error instanceof BuiltMessageError) return { refused: refuse("design", error.message), posted: null };
    if (!(error instanceof BuiltMessageSendError)) throw error;
    const { messageIds, cause } = error;
    if (old) return stayThere(explainFailure(cause, what, guild.id, false), channel, messageIds, old);
    return { refused: explainFailure(cause, what, guild.id, messageIds.length > 0), posted: { channel, messageIds, isWhole: false } };
  }
}

/** Edits what the servers that follow the channel have. Null when they have nothing, or when it has to be posted again. */
async function editForFollowers(
  message: PublishBuiltMessageInput,
  old: OldPost,
  channel: MessageChannel,
  expected: boolean,
): Promise<{ messageIds: string[]; atFollowers: string[] } | { failure: BuiltMessageSendError } | null> {
  if (old.channel.id !== channel.id) return null;
  const { published, areThere, isIncomplete } = await readFollowers(channel, old.messageIds, expected);
  if (!areThere || isIncomplete) return null;
  // In the order of the channel. The row can have one first that couldn't be deleted.
  const messageIds = [...old.messageIds].sort((a, b) => (BigInt(a) < BigInt(b) ? -1 : 1));
  try {
    const edited = await publishBuiltMessage({ ...message, previous: { channel, messageIds }, onlyEdit: true });
    return { messageIds: edited.messageIds, atFollowers: published };
  } catch (error) {
    if (error instanceof CantEditError) return null;
    if (error instanceof BuiltMessageSendError) return { failure: error };
    throw error;
  }
}

const explainHalfEdit = (refused: Refused, channel: MessageChannel, done: number): Refused =>
  refused.code === "partly_sent" ? refused : refuse(refused.code, `${refused.error} ${done > 0 ? "A part of it has changed already." : `Nothing changed in #${channel.name}.`}`);

/** The new one didn't get to its channel whole. The old one still works, so what there is of the new one goes. */
async function stayThere(refused: Refused, channel: MessageChannel, sent: string[], old: OldPost): Promise<PostDesignResult> {
  const { left } = await deletePosts(channel, sent);
  const moves = old.channel.id !== channel.id;
  const where = [
    `Nothing changed in #${old.channel.name}.`,
    ...(moves && left.length > 0 ? [`A part of the new one is in #${channel.name}. Delete that part yourself in Discord.`] : []),
  ];
  // In the same channel the row can remember what stayed, and the next try deletes it.
  const messageIds = moves ? old.messageIds : [...left, ...old.messageIds];
  return { refused: refuse(refused.code, [refused.error, ...where].join(" ")), posted: { channel: old.channel, messageIds, isWhole: false } };
}

// Nothing knows about the old one after this, so only a person can still take it away.
const explainLeftover = (what: Subject["what"], channelName: string, oldName: string): string =>
  `The ${what} is in #${channelName} now, but the bot couldn't delete the old one in #${oldName}. Delete that one yourself in Discord.`;

const explainTwice = (what: Subject["what"], channelName: string): string =>
  `The new ${what} is in #${channelName}, but the bot couldn't delete the old one there. Try again, and the bot deletes it.`;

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
