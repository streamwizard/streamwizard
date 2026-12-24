import { breakMentions } from "@repo/discord-api/mentions";
import { validateMessage, type MessageIssue } from "./limits";
import type { BuiltMessage } from "./schema";
import { escapeMarkdown } from "./text";
import { WELCOME_VARIABLES, mapMessageTexts, replaceVariables, tokenize, type TextSpot } from "./variables";

// Fills in a streamer's welcome message. {user} becomes a mention of the
// member who joined, which our code writes itself: anything in the streamer's
// text or in a name that looks like a mention is broken up, so nothing else in
// the message can ping.

export interface WelcomeFacts {
  userId: string;
  /** For the places where Discord shows no mentions, like a title. */
  userName: string;
  serverName: string;
  memberCount: number;
}

const KEYS = WELCOME_VARIABLES.map((variable) => variable.key);

/**
 * One text with {user}, {server} and {member_count} filled in. `spot` says
 * what Discord makes of the text: only "rich" shows a mention, and "plain"
 * would show the backslashes that keep a name's markdown out of the others.
 */
export function fillWelcomeText(text: string, facts: WelcomeFacts, spot: TextSpot = "rich"): string {
  const shown = (name: string) => (spot === "plain" ? name : escapeMarkdown(name));
  const values = { server: shown(facts.serverName), member_count: facts.memberCount.toLocaleString("en-US") };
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

/** The most room a member can take. A name is 32 characters, and an emoji, like an escaped character, counts for two. */
const LONGEST_MEMBER = { userId: "9".repeat(20), userName: "😀".repeat(32), memberCount: 99_999_999 };

/**
 * Everything wrong with a welcome message, for the save. A text that fits as
 * typed can still be too long with a name in it, and then only the members
 * with a long name would get no welcome.
 */
export function validateWelcome(message: BuiltMessage, serverName: string): MessageIssue[] {
  const issues = validateMessage(message, { allowedVariables: KEYS });
  if (issues.length > 0) return issues;
  return validateMessage(resolveWelcome(message, { ...LONGEST_MEMBER, serverName })).map((issue) => ({
    ...issue,
    message: `With a long name filled in: ${issue.message}`,
  }));
}
