import { breakMentions } from "@repo/discord-api/mentions";
import { validateMessage, type MessageIssue } from "./limits";
import { updateElement } from "./model";
import type { BuiltMessage, EmbedElement } from "./schema";
import { escapeMarkdown } from "./text";
import { BOOST_VARIABLES, LEAVE_VARIABLES, WELCOME_VARIABLES, mapMessageTexts, replaceVariables, tokenize, type TextSpot } from "./variables";

// Fills in a streamer's join, leave or boost message. {user} becomes a mention of the
// member it is about, which our code writes itself: anything in the streamer's
// text or in a name that looks like a mention is broken up, so nothing else in
// the message can ping.

export interface WelcomeFacts {
  userId: string;
  /** For the places where Discord shows no mentions, like a title. */
  userName: string;
  /** The name of their account, which nobody else has. */
  accountName: string;
  /** When they made it, in milliseconds. */
  accountCreated: number;
  serverName: string;
  memberCount: number;
  /** Only a boost message shows it. */
  boostCount?: number;
}

const DATE = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });
const PLURAL = new Intl.PluralRules("en", { type: "ordinal" });
const ENDINGS: Partial<Record<Intl.LDMLPluralRule, string>> = { one: "st", two: "nd", few: "rd" };

const count = (value: number): string => value.toLocaleString("en-US");
/** 1st, 22nd, 1,204th. */
const ordinal = (value: number): string => count(value) + (ENDINGS[PLURAL.select(value)] ?? "th");

const KEYS = WELCOME_VARIABLES.map((variable) => variable.key);

/**
 * One text with every variable filled in. `spot` says
 * what Discord makes of the text: only "rich" shows a mention, and "plain"
 * would show the backslashes that keep a name's markdown out of the others.
 */
export function fillWelcomeText(text: string, facts: WelcomeFacts, spot: TextSpot = "rich"): string {
  const shown = (name: string) => (spot === "plain" ? name : escapeMarkdown(name));
  const values = {
    name: shown(facts.userName),
    username: shown(facts.accountName),
    account_created: DATE.format(facts.accountCreated),
    server: shown(facts.serverName),
    member_count: count(facts.memberCount),
    boost_count: count(facts.boostCount ?? 0),
    member_number: ordinal(facts.memberCount),
  };
  if (spot !== "rich") return breakMentions(replaceVariables(text, { ...values, user: shown(facts.userName) }));

  const runs = [""];
  for (const segment of tokenize(text, KEYS)) {
    if (segment.type === "variable" && segment.key === "user") runs.push("");
    else runs[runs.length - 1] += segment.type === "text" ? segment.value : replaceVariables(segment.raw, values);
  }
  return runs.map(breakMentions).join(`<@${facts.userId}>`);
}

/** The whole message filled in. Send it with `allowed_mentions` for that one user and nobody else. */
export const resolveWelcome = (message: BuiltMessage, facts: WelcomeFacts): BuiltMessage =>
  mapMessageTexts(message, (text, spot) => fillWelcomeText(text, facts, spot));

/** How many texts a message about a member can have besides the one that is in it. */
export const MAX_MORE_TEXTS = 5;

/** The text block whose text the others can take the place of: the first one. */
export const findTextBlock = (message: BuiltMessage): EmbedElement | undefined =>
  message.elements.find((element): element is EmbedElement => element.type === "embed");

/** The message with this text in its first text block. Without a text block it stays as it is. */
export function withText(message: BuiltMessage, text: string): BuiltMessage {
  const block = findTextBlock(message);
  return block ? updateElement(message, block.id, { description: text }) : message;
}

/** The message with each of its texts: its own first, then the others. */
export const withEachText = (message: BuiltMessage, texts: readonly string[]): [BuiltMessage, ...BuiltMessage[]] => [
  message,
  ...(findTextBlock(message) ? texts.map((text) => withText(message, text)) : []),
];

/** The most room a member can take. A name is 32 characters, and an emoji, like an escaped character, counts for two. */
const LONGEST_MEMBER = {
  userId: "9".repeat(20),
  userName: "😀".repeat(32),
  accountName: "_".repeat(32),
  accountCreated: Date.UTC(2026, 8, 30),
  memberCount: 99_999_999,
  boostCount: 99_999,
};

/** Everything wrong with a join message, for the save. */
export const validateWelcome = (message: BuiltMessage, serverName: string): MessageIssue[] => validateFilled(message, serverName, KEYS);

/** Everything wrong with a leave message, for the save. */
export const validateLeave = (message: BuiltMessage, serverName: string): MessageIssue[] =>
  validateFilled(message, serverName, LEAVE_VARIABLES.map((variable) => variable.key));

/** Everything wrong with a boost message, for the save. */
export const validateBoost = (message: BuiltMessage, serverName: string): MessageIssue[] =>
  validateFilled(message, serverName, BOOST_VARIABLES.map((variable) => variable.key));

/**
 * A text that fits as typed can still be too long with a name in it, and then
 * only the members with a long name would get no message.
 */
function validateFilled(message: BuiltMessage, serverName: string, allowedVariables: string[]): MessageIssue[] {
  const issues = validateMessage(message, { allowedVariables });
  if (issues.length > 0) return issues;
  return validateMessage(resolveWelcome(message, { ...LONGEST_MEMBER, serverName })).map((issue) => ({
    ...issue,
    message: `With a long name filled in: ${issue.message}`,
  }));
}
