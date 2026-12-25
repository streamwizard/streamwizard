import {
  DEFAULT_TICKET_MESSAGES,
  replaceVariables,
  TICKET_INVITATION,
  TICKET_MESSAGE_VARIABLES,
  TICKET_OPENING_VARIABLES,
  type TicketMessageKey,
  type VariableDefinition,
} from "@repo/discord-message";

// The texts the bot posts around a ticket, the way a streamer changes them.
// What isn't changed isn't stored, so it stays what the bot says by itself.

/** The placeholders in a streamer's words. A text that can hold one the list doesn't name still may. */
const WORDS: Record<string, Omit<VariableDefinition, "key">> = {
  "server.name": { label: "Server name", sample: "Koala Kingdom" },
  "member.mention": { label: "Member", sample: "@Wumpus" },
  "member.name": { label: "Member's name", sample: "Wumpus" },
  "ticket.number": { label: "Ticket number", sample: "#0042" },
  "ticket.category": { label: "Subject", sample: "Question" },
  "ticket.subject": { label: "Title", sample: "I won the giveaway" },
  "ticket.close_reason": { label: "Reason", sample: "All sorted" },
  "stats.avg_response": { label: "Usual answer time", sample: "2h 10m" },
  "stale.hours": { label: "Quiet hours", sample: "48" },
  "close.hours": { label: "Hours until it closes", sample: "24" },
  "request.hours": { label: "Hours to answer", sample: "24" },
  "hours.next_opening": { label: "When you're back", sample: "in 14 hours" },
};

/** The ones with a button under the text. */
const OFFERED: Record<TicketMessageKey, string[]> = {
  closeDm: ["server.name", "ticket.number", "ticket.subject", "ticket.close_reason"],
  feedbackPrompt: ["server.name", "ticket.number"],
  staleWarning: ["member.mention", "stale.hours"],
  closingSoon: ["member.mention", "stale.hours", "close.hours"],
  autoClosed: ["close.hours"],
  closeRequest: ["member.mention", "request.hours"],
  workingHoursNotice: ["member.mention", "hours.next_opening"],
};
/**
 * How long each can be. The closing message is one message of 2,000 characters
 * at most, with the reason and the question for a rating in it. The two that
 * ping leave room for the most roles a streamer can pick.
 */
export const TEXT_MAX: Record<TicketMessageKey, number> = {
  closeDm: 1000,
  feedbackPrompt: 400,
  autoClosed: 500,
  staleWarning: 1000,
  closingSoon: 1000,
  closeRequest: 1000,
  workingHoursNotice: 1000,
};
const OFFERED_IN_OPENING = ["member.mention", "server.name", "ticket.category", "stats.avg_response"];

export interface BotTextVariables {
  /** With a button. */
  offered: VariableDefinition[];
  /** Everything the bot fills in there. */
  known: VariableDefinition[];
}

function inOurWords(variables: readonly VariableDefinition[], offered: readonly string[]): BotTextVariables {
  // Only StreamWizard's own server has products.
  const known = variables.filter(({ key }) => key !== "ticket.product").map((variable) => ({ ...variable, ...WORDS[variable.key] }));
  return { known, offered: offered.flatMap((key) => known.find((variable) => variable.key === key) ?? []) };
}

export const messageVariables = (key: TicketMessageKey): BotTextVariables => inOurWords(TICKET_MESSAGE_VARIABLES[key], OFFERED[key]);
export const OPENING_VARIABLES = inOurWords(TICKET_OPENING_VARIABLES, OFFERED_IN_OPENING);

/** The text with an example for everything the bot fills in. `chosen`: what the settings make of it now, by placeholder. */
export const withSamples = (text: string, variables: readonly VariableDefinition[], chosen: Record<string, string> = {}): string =>
  replaceVariables(text, Object.fromEntries(variables.map(({ key, sample }) => [key, chosen[key] ?? sample])));

/** What the example of a text doesn't show. */
export function exampleNote(key: TicketMessageKey, text: string): string | undefined {
  if (key === "closeDm" && text.includes(TICKET_INVITATION)) {
    return `The bot leaves out "${TICKET_INVITATION}" when they can't open another one, or have to wait for it.`;
  }
  // It is the only warning they get.
  if (key === "closingSoon" && text.trim() !== "" && !text.includes("[close.hours]")) {
    return `This doesn't say when the ticket closes. Add "${WORDS["close.hours"]?.label}", so nobody is surprised.`;
  }
  return undefined;
}

/** The texts of a form as they are stored. Null for one that is empty or the bot's own: that isn't stored. */
export const toStoredTexts = (texts: Partial<Record<TicketMessageKey, string>>): Record<string, string | null> =>
  Object.fromEntries(Object.entries(texts).map(([key, text]) => [key, text === "" || text === DEFAULT_TICKET_MESSAGES[key as TicketMessageKey] ? null : text]));
