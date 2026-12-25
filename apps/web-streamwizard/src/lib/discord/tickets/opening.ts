import { type BuiltMessage, createMessage, parseTicketOpening, TICKET_OPENING_MAX_EMBEDS, validateMessage } from "@repo/discord-message";
import { firstText } from "./panel";
import { OPENING_VARIABLES } from "./texts";

// What a new ticket says first. The bot posts a whole design, of which this is
// the text of its first embed.

/** Discord takes more, but nobody reads it above their own question. */
export const OPENING_MAX = 2000;
/** Discord's own blurple: the message is the server's, not StreamWizard's. */
const COLOR = 0x5865f2;

export const openingText = (stored: unknown): string => {
  const design = parseTicketOpening(stored);
  return design ? (firstText(design)?.description ?? "") : "";
};

/** The design with this text in it, or null for no text. Whatever else is in the stored one stays. */
export function toOpening(text: string, stored: unknown): BuiltMessage | null {
  if (text === "") return null;
  const design = parseTicketOpening(stored);
  const embed = design && firstText(design);
  if (!design || !embed) return createMessage([{ type: "embed", title: "", description: text, color: COLOR, fields: [], footer: "" }]);
  return { ...design, elements: design.elements.map((element) => (element === embed ? { ...embed, description: text } : element)) };
}

/** Why Discord wouldn't take this design, or null. */
export const openingProblem = (design: BuiltMessage): string | null =>
  validateMessage(design, { maxElements: TICKET_OPENING_MAX_EMBEDS, allowedVariables: OPENING_VARIABLES.known.map(({ key }) => key) })[0]?.message ?? null;
