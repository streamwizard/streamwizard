import type { MessageIssue } from "./limits";
import { fillWithMention, validateFilled } from "./mention-text";
import type { BuiltMessage } from "./schema";
import { escapeMarkdown } from "./text";
import { BOOST_VARIABLES, LEAVE_VARIABLES, mapMessageTexts, type TextSpot, type VariableDefinition, WELCOME_VARIABLES } from "./variables";

// Fills in a streamer's join, leave or boost message. {user} becomes a mention of the
// member it is about. See mention-text.ts for what in it can ping.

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
  return fillWithMention(text, { key: "user", mention: `<@${facts.userId}>`, name: shown(facts.userName), values }, spot);
}

/** The whole message filled in. Send it with `allowed_mentions` for that one user and nobody else. */
export const resolveWelcome = (message: BuiltMessage, facts: WelcomeFacts): BuiltMessage =>
  mapMessageTexts(message, (text, spot) => fillWelcomeText(text, facts, spot));

/** The most room a member can take. A name is 32 characters, and an emoji, like an escaped character, counts for two. */
const LONGEST_MEMBER = {
  userId: "9".repeat(20),
  userName: "😀".repeat(32),
  accountName: "_".repeat(32),
  accountCreated: Date.UTC(2026, 8, 30),
  memberCount: 99_999_999,
  boostCount: 99_999,
};

/**
 * A text that fits as typed can still be too long with a name in it, and then
 * only the members with a long name would get no message.
 */
const validator =
  (variables: readonly VariableDefinition[]) =>
  (message: BuiltMessage, serverName: string): MessageIssue[] =>
    validateFilled(message, variables, () => resolveWelcome(message, { ...LONGEST_MEMBER, serverName }), "With a long name filled in");

/** Everything wrong with a join message, for the save. */
export const validateWelcome = validator(WELCOME_VARIABLES);

/** Everything wrong with a leave message, for the save. */
export const validateLeave = validator(LEAVE_VARIABLES);

/** Everything wrong with a boost message, for the save. */
export const validateBoost = validator(BOOST_VARIABLES);
