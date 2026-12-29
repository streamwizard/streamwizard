import { DISCORD_LIMITS, type ApiEmbed } from "@repo/discord-message";
import { cutText } from "@repo/discord-message/text";

// Texts with their placeholders filled in, made to fit what Discord takes. The
// dashboard checks the text as it is typed; a name or a mention can be longer
// than the placeholder it stands for.

/** The plain text of a message. */
export const CONTENT_MAX = 2000;

/** What Discord shows as one thing: a mention, a channel, a server's own emoji, a time, a command. */
const PIECE = /<(?:@[!&]?\d+|#\d+|a?:\w+:\d+|t:-?\d+(?::\w)?|\/[^<>:]+:\d+|id:\w+)>/g;

/** The text in at most `max` characters, with "…" where it was cut. A mention or an emoji stays whole, or goes. */
export function cutFilledText(text: string, max: number): string {
  if (text.length <= max) return text;
  const end = max - 1;
  const cutThrough = [...text.matchAll(PIECE)].find(({ 0: piece, index }) => index < end && index + piece.length > end);
  return cutText(text, cutThrough ? cutThrough.index + 1 : max);
}

/** Cuts the longest texts, all to the same length, until together they fit in `room` characters. */
export function fitTexts(texts: string[], room: number): string[] {
  let left = room;
  for (const [index, length] of texts.map((text) => text.length).sort((a, b) => a - b).entries()) {
    const share = Math.floor(left / (texts.length - index));
    if (length > share) return texts.map((text) => cutFilledText(text, share));
    left -= length;
  }
  return texts;
}

/** An embed as Discord takes it: every part shortened to its own limit, and then the longest ones until the whole fits. */
export function fitEmbed(embed: ApiEmbed): ApiEmbed {
  const fields = embed.fields ?? [];
  const [author, title, description, footer, ...inFields] = fitTexts(
    [
      cutFilledText(embed.author?.name ?? "", DISCORD_LIMITS.embedAuthor),
      cutFilledText(embed.title ?? "", DISCORD_LIMITS.embedTitle),
      cutFilledText(embed.description ?? "", DISCORD_LIMITS.embedDescription),
      cutFilledText(embed.footer?.text ?? "", DISCORD_LIMITS.embedFooter),
      ...fields.flatMap(({ name, value }) => [
        cutFilledText(name, DISCORD_LIMITS.embedFieldName),
        cutFilledText(value, DISCORD_LIMITS.embedFieldValue),
      ]),
    ],
    DISCORD_LIMITS.embedTotalCharacters,
  );
  return {
    ...embed,
    ...(author && { author: { ...embed.author, name: author } }),
    ...(title && { title }),
    ...(description && { description }),
    ...(footer && { footer: { ...embed.footer, text: footer } }),
    ...(fields.length > 0 && {
      fields: fields.map((field, index) => ({ ...field, name: inFields[2 * index]!, value: inFields[2 * index + 1]! })),
    }),
  };
}
