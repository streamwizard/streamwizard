import { z } from "zod";
import { findUnknownVariables, placeholderFor, type VariableDefinition } from "./variables";

// The name of a ticket's channel. A subject has a template for it, which the
// dashboards check and show an example of, and the bot makes the channel with.

export const TICKET_CHANNEL_VARIABLES: VariableDefinition[] = [
  { key: "ticket.number", label: "Ticket number", sample: "0042" },
  { key: "ticket.category", label: "Subject", sample: "Question" },
  { key: "member.name", label: "Who opened it", sample: "Wumpus" },
];

/** Discord's own limit for the name of a channel. */
export const TICKET_CHANNEL_NAME_MAX = 100;

export const ticketChannelNameSchema = z
  .string()
  .trim()
  .min(1, "The channel name can't be empty.")
  .max(TICKET_CHANNEL_NAME_MAX, `A channel name can have ${TICKET_CHANNEL_NAME_MAX} characters.`)
  // Discord would make these dashes anyway; saying so now beats a surprise in the channel list.
  .regex(/^[a-z0-9_\-[\].]+$/, "Channel names take lowercase letters, numbers, dashes and underscores, and no spaces.")
  .superRefine((template, ctx) => {
    const [unknown] = findUnknownVariables(template, TICKET_CHANNEL_VARIABLES.map(({ key }) => key));
    if (unknown) ctx.addIssue({ code: "custom", message: `The bot can't fill in ${placeholderFor(unknown)} in a channel name.` });
  });

const NAME_VARIABLE = /\[([a-z]+\.[a-z_]+)\]/g;

/**
 * A ticket channel's name from the subject's template. Discord lowercases
 * names and allows letters, digits, dashes and underscores, so everything else
 * becomes a dash here rather than failing the channel create.
 */
export function renderTicketChannelName(template: string, values: Record<string, string>, fallback: string): string {
  const name = template
    .replace(NAME_VARIABLE, (raw, key: string) => values[key] ?? raw)
    .normalize("NFKD")
    .replace(/\p{M}+/gu, "")
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, "-")
    .replace(/-{2,}/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, TICKET_CHANNEL_NAME_MAX);
  return name || fallback;
}
