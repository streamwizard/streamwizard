import { VILLAGER_MAX_TEXT } from "@repo/schemas/minecraft/villager";
import { z } from "zod";

// Which Twitch chat lines a villager may say, and how they read once cleaned. Only words: emotes, cheermotes and GIFs
// are dropped, links and !commands are skipped whole, and so are the usual chat bots.

/** Common chat bots (the chat widget's default hidden users, packages/ui chat-widget-config.ts). */
const BOTS: ReadonlySet<string> = new Set(["streamwizardbot", "nightbot", "streamelements", "streamlabs", "moobot", "fossabot", "wizebot", "sery_bot"]);

/** The fields we read of a channel.chat.message event (the bot's payload; it also carries more). */
const chatMessageSchema = z.object({
  broadcaster_user_id: z.string(),
  chatter_user_id: z.string(),
  chatter_user_login: z.string(),
  chatter_user_name: z.string(),
  message_id: z.string(),
  message: z.object({
    text: z.string(),
    fragments: z.array(z.object({ type: z.string(), text: z.string() })).optional(),
  }),
  source_broadcaster_user_id: z.string().nullable().optional(),
});

export interface ChatLine {
  /** Twitch message id: a deleted message must not be said. */
  id: string;
  chatterId: string;
  /** Lowercase login, for clear_user_messages. */
  chatterLogin: string;
  chatter: string;
  text: string;
}

const LINK = /\b(?:https?:\/\/|www\.)\S+|\b[a-z0-9-]+\.(?:com|net|org|tv|gg|io|nl|be|de|co|me|ly|xyz|app|dev)\b(?:\/\S*)?/i;
const LETTERS = /\p{L}/gu;

/** Text for the voice: whitespace collapsed, <> stripped (SSML-ish tags), cut at a word boundary. */
export function cleanText(text: string): string {
  const flat = text.replace(/[<>]/g, "").replace(/\s+/g, " ").trim();
  if (flat.length <= VILLAGER_MAX_TEXT) return flat;
  const cut = flat.slice(0, VILLAGER_MAX_TEXT);
  const space = cut.lastIndexOf(" ");
  return space > VILLAGER_MAX_TEXT / 2 ? cut.slice(0, space) : cut;
}

/** The line a villager may say, or null when this message is not one to say. */
export function chatLine(payload: unknown): ChatLine | null {
  const parsed = chatMessageSchema.safeParse(payload);
  if (!parsed.success) return null;
  const event = parsed.data;
  // Shared chat: a line from the other channel shows up here too; it belongs to that streamer's villagers
  if (event.source_broadcaster_user_id && event.source_broadcaster_user_id !== event.broadcaster_user_id) return null;
  if (BOTS.has(event.chatter_user_login.toLowerCase())) return null;
  const raw = event.message.text.trim();
  if (raw.startsWith("!")) return null;
  if (LINK.test(raw)) return null;
  // Only words: emotes and cheermotes are images, said aloud they are noise ("Kappa", "Cheer100")
  const fragments = event.message.fragments;
  const words = fragments ? fragments.filter((f) => f.type === "text" || f.type === "mention").map((f) => f.text).join("") : raw;
  const text = cleanText(words);
  if ((text.match(LETTERS)?.length ?? 0) < 2) return null;
  return { id: event.message_id, chatterId: event.chatter_user_id, chatterLogin: event.chatter_user_login.toLowerCase(), chatter: event.chatter_user_name || event.chatter_user_login, text };
}

/** What a moderation event removes from the queue. */
export type ChatRemoval = { kind: "message"; id: string } | { kind: "user"; login: string; userId: string } | { kind: "all" };

const deleteSchema = z.object({ message_id: z.string() });
const clearUserSchema = z.object({ target_user_id: z.string(), target_user_login: z.string() });

export const CHAT_MESSAGE = "channel.chat.message";
export const CHAT_MESSAGE_DELETE = "channel.chat.message_delete";
export const CHAT_CLEAR_USER = "channel.chat.clear_user_messages";
export const CHAT_CLEAR = "channel.chat.clear";

/** The removal a moderation event asks for, or null when it isn't one (or malformed). */
export function chatRemoval(type: string, payload: unknown): ChatRemoval | null {
  if (type === CHAT_CLEAR) return { kind: "all" };
  if (type === CHAT_MESSAGE_DELETE) {
    const parsed = deleteSchema.safeParse(payload);
    return parsed.success ? { kind: "message", id: parsed.data.message_id } : null;
  }
  if (type === CHAT_CLEAR_USER) {
    const parsed = clearUserSchema.safeParse(payload);
    return parsed.success ? { kind: "user", login: parsed.data.target_user_login.toLowerCase(), userId: parsed.data.target_user_id } : null;
  }
  return null;
}
