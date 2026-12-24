import { renderTicketChannelName, TICKET_CHANNEL_VARIABLES } from "@repo/discord-message";

const SAMPLES = Object.fromEntries(TICKET_CHANNEL_VARIABLES.map(({ key, sample }) => [key, sample]));

/** What is typed, the way Discord writes the name of a channel. */
export const asChannelName = (typed: string): string => typed.toLowerCase().replace(/\s+/g, "-");

/** What the bot would call the channel of ticket 42, opened by Wumpus. */
export const exampleTicketChannel = (template: string, subject: string): string =>
  renderTicketChannelName(template, { ...SAMPLES, ...(subject.trim() && { "ticket.category": subject }) }, "ticket-0042");
