import { type BuiltMessage, type EmbedElement, type TicketPanel, TICKET_PANEL_VARIABLES, ticketPanelSchema, validateMessage } from "@repo/discord-message";
import { SERVER_TICKET_PANEL } from "@repo/supabase/queries/tickets/server-defaults";

// A ticket panel the way a streamer edits it: a title, a text and a button.
// The bot posts the whole design, of which this is the part they can change.

export interface PanelText {
  title: string;
  text: string;
  buttonLabel: string;
  buttonEmoji: string | null;
  layout: TicketPanel["layout"];
}

const FIRST_DESIGN = ticketPanelSchema.parse(SERVER_TICKET_PANEL);

/** Null when what is saved can't be read. */
export function readDesign(panel: unknown): TicketPanel | null {
  const parsed = ticketPanelSchema.safeParse(panel);
  return parsed.success ? parsed.data : null;
}

/** The first embed, of which a streamer edits the text. */
export const firstText = (message: BuiltMessage): EmbedElement | undefined =>
  message.elements.find((element): element is EmbedElement => element.type === "embed");

function textOf({ buttonLabel, buttonEmoji, layout, message }: TicketPanel): PanelText {
  const embed = firstText(message);
  return { title: embed?.title ?? "", text: embed?.description ?? "", buttonLabel, buttonEmoji, layout };
}

/** What a new panel says. */
export const FIRST_PANEL = textOf(FIRST_DESIGN);

/** What the closed list on a panel says. */
export const MENU_TEXT = FIRST_DESIGN.menuPlaceholder;

export const panelText = (design: TicketPanel | null): PanelText => (design ? textOf(design) : FIRST_PANEL);

/** The design with this text in it. Whatever else is in the saved one stays. */
export function toDesign({ title, text, ...button }: PanelText, saved: TicketPanel | null): TicketPanel {
  const design = saved && firstText(saved.message) ? saved : FIRST_DESIGN;
  const embed = firstText(design.message);
  const elements = design.message.elements.map((element) => (element === embed ? { ...embed, title, description: text } : element));
  return { ...design, ...button, message: { ...design.message, elements } };
}

/** Why Discord wouldn't take this design, or null. */
export const designProblem = (design: TicketPanel): string | null =>
  validateMessage(design.message, { allowedVariables: TICKET_PANEL_VARIABLES.map(({ key }) => key) })[0]?.message ?? null;
