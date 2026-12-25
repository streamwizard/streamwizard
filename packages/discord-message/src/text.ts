import { breakMentions } from "@repo/discord-api/mentions";
import { replaceVariables, type VariableValues } from "./variables";

// Text from Twitch and from streamers, made ready for a Discord message.

// Twitch allows less for both; these stop anything longer from filling the post.
export const TITLE_MAX = 200;
export const NAME_MAX = 100;

// Splits text the way a reader does: a flag, a family or an accented letter is one piece.
const characters = new Intl.Segmenter("en", { granularity: "grapheme" });

/**
 * The text in at most `max` characters as Discord counts them (UTF-16 code
 * units), with "…" where it was cut. Emoji stay whole.
 */
export function cutText(text: string, max: number): string {
  if (text.length <= max) return text;
  if (max < 1) return "";
  let kept = "";
  for (const { segment } of characters.segment(text)) {
    if (kept.length + segment.length > max - 1) break;
    kept += segment;
  }
  // A cut right after an escaping backslash would show the backslash.
  const escapes = /\\*$/.exec(kept)?.[0].length ?? 0;
  return `${(escapes % 2 === 1 ? kept.slice(0, -1) : kept).trimEnd()}…`;
}

/** Discord makes a card of these even without https:// in front: an invite, a gift, a server template. */
const DISCORD_ADDRESS = /(?<!https?:\/\/[^\s<>[\]|`]*)discord(?:app)?\.(?:gg|com|gift|new)(?=\/)/gi;
/** Nobody sees it, and an address with it is only text. */
export const ZERO_WIDTH_SPACE = "\u200b";

/**
 * Shown as typed: an asterisk stays an asterisk instead of starting bold text,
 * and discord.gg/name stays a name instead of becoming an invite. Whole web
 * addresses are left alone: Discord styles nothing in them, and would take a
 * backslash as part of the address.
 */
export const escapeMarkdown = (text: string): string =>
  text
    .replace(/https?:\/\/[^\s<>[\]|`]+|[\\*_~`|[\]<>]/g, (found) => (found.length > 1 ? found : `\\${found}`))
    .replace(/^[#+-]/gm, "\\$&")
    .replace(DISCORD_ADDRESS, `$&${ZERO_WIDTH_SPACE}`);

/** A title or a name as one line of plain text that pings nobody, cut to `max` characters before escaping. */
export const oneLine = (text: string, max: number): string =>
  breakMentions(escapeMarkdown(cutText(text.replace(/[\s\p{Cc}]+/gu, " ").trim(), max)));

/** A streamer's own text with its placeholders filled in. Nothing in it pings, whoever wrote it. */
export const fillText = (text: string, values: VariableValues): string => breakMentions(replaceVariables(text, values)).trim();

/** "2h 13m", "48m", "under a minute". */
export function formatLength(seconds: number): string {
  const minutes = Math.max(0, Math.round(seconds / 60));
  if (minutes < 1) return "under a minute";
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  if (hours === 0) return `${rest}m`;
  return rest === 0 ? `${hours}h` : `${hours}h ${rest}m`;
}

/** The address when Discord can load a picture from it, else null: a bad one makes Discord refuse the whole message. */
export function pictureUrl(url: string | null | undefined): string | null {
  return url && URL.canParse(url) && new URL(url).protocol === "https:" ? url : null;
}
