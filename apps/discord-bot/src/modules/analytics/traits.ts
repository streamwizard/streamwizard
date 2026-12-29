import { type Message, MessageType } from "discord.js";
import type { MessageTrait } from "./counter";

// What there is to know about a message without looking at its text. For what
// comes in now, and for the old ones that are read once.

/** What somebody wrote themselves. The rest is Discord saying that somebody joined, boosted or pinned something. */
const WRITTEN: ReadonlySet<MessageType> = new Set([MessageType.Default, MessageType.Reply]);

/** The longest emoji the database takes. */
export const EMOJI_MAX = 80;

export const countsAsMessage = ({ author, webhookId, type }: Message): boolean => !author.bot && !webhookId && WRITTEN.has(type);

/** `inThread`: an old thread isn't in the memory of the bot, so its messages can't tell. */
export function traitsOf({ type, attachments }: Message, inThread: boolean): MessageTrait[] {
  const traits: MessageTrait[] = [];
  if (type === MessageType.Reply) traits.push("replies");
  if (attachments.size > 0) traits.push("files");
  if (inThread) traits.push("thread_messages");
  return traits;
}
