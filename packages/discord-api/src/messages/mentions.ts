/** A zero-width space: nobody sees it, and Discord no longer reads a mention. */
const BREAK = "\u200b";

/** The word, also with characters in it that nobody sees. Discord may take those out of a message, which would make the mention whole again. */
const word = (letters: string) => Array.from(letters).join("\\p{C}*");
const EVERYBODY = new RegExp(`@(?!${BREAK})(?=\\p{C}*(?:${word("everyone")}|${word("here")}))`, "giu");
const SOMEBODY = new RegExp(`<(?!${BREAK})(?=\\p{C}*@)`, "gu");

/**
 * Text in which nothing pings: @everyone, @here and mentions of people and
 * roles (<@id>, <@!id>, <@&id>) are broken up but still read the same. Run it
 * on the text after its variables are filled in, so two values next to each
 * other can't make a mention together. Running it twice changes nothing more.
 * It adds characters: cut to Discord's limits afterwards.
 */
export function breakMentions(text: string): string {
  return text.replace(EVERYBODY, `@${BREAK}`).replace(SOMEBODY, `<${BREAK}`);
}
