import { z } from "zod";

const SERVER_EMOJI = /^<a?:\w{2,32}:\d{17,20}>$/;

/** One picture, also with a skin tone. */
const PICTURE = /(?=\p{Emoji})\p{Extended_Pictographic}(?:\ufe0f|\p{Emoji_Modifier})?/u.source;
/** The letters after 🏴 that make it the flag of a region, like Scotland. */
const REGION = /[\u{e0020}-\u{e007e}]+\u{e007f}/u.source;
/** One emoji and nothing else: a key like 1️⃣, a flag, or pictures joined into one, like a family. */
const ONE_EMOJI = new RegExp(`^(?:[0-9#*]\\ufe0f?\\u20e3|\\p{Regional_Indicator}{1,2}|${PICTURE}(?:${REGION}|(?:\\u200d${PICTURE})*))$`, "u");

/**
 * An emoji that Discord takes on a button or in a list: a standard one, or one
 * of a server written as <:name:id>. It refuses the whole message over
 * anything else. Empty is none.
 */
export const discordEmojiSchema = z
  .string()
  .trim()
  .max(64, "Use one emoji.")
  .refine((value) => value === "" || SERVER_EMOJI.test(value) || ONE_EMOJI.test(value), "Use one emoji, or leave it empty.")
  .transform((value) => value || null);

/** An emoji of a server can't be drawn outside Discord, so its name stands in for it. */
export const emojiForDisplay = (emoji: string | null): string | null => emoji?.replace(/^<a?:(\w+):\d+>$/, ":$1:") || null;

/** The emoji the way Discord's API takes it. */
export function toDiscordEmoji(emoji: string): { id?: string; name: string; animated?: boolean } {
  const [, animated, name, id] = /^<(a?):(\w+):(\d+)>$/.exec(emoji) ?? [];
  return name && id ? { id, name, ...(animated && { animated: true }) } : { name: emoji };
}
