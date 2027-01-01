import { breakMentions } from "@repo/discord-api/mentions";
import { validateMessage, type MessageIssue } from "./limits";
import type { BuiltMessage } from "./schema";
import { replaceVariables, tokenize, type TextSpot, type VariableDefinition, type VariableValues } from "./variables";

// For the messages about one or more members, like the welcome and the
// birthdays. One variable is a mention, and our code writes that itself:
// anything in the streamer's text or in a name that looks like a mention is
// broken up, so nothing else in the message can ping.

export interface MentionValues {
  /** The variable that is the mention, like "user". */
  key: string;
  mention: string;
  /** For the places where Discord shows no mentions, like a title. */
  name: string;
  /** The other variables. */
  values: VariableValues;
}

/** One text with every variable filled in. Only "rich" shows a mention. */
export function fillWithMention(text: string, { key, mention, name, values }: MentionValues, spot: TextSpot): string {
  if (spot !== "rich") return breakMentions(replaceVariables(text, { ...values, [key]: name }));

  const runs = [""];
  for (const segment of tokenize(text, [key, ...Object.keys(values)])) {
    if (segment.type === "variable" && segment.key === key) runs.push("");
    else runs[runs.length - 1] += segment.type === "text" ? segment.value : replaceVariables(segment.raw, values);
  }
  return runs.map(breakMentions).join(mention);
}

/** Everything wrong with a message, also once the longest names there can be are in it. */
export function validateFilled(message: BuiltMessage, variables: readonly VariableDefinition[], fillLongest: () => BuiltMessage, when: string): MessageIssue[] {
  const issues = validateMessage(message, { allowedVariables: variables.map((variable) => variable.key) });
  if (issues.length > 0) return issues;
  return validateMessage(fillLongest()).map((issue) => ({ ...issue, message: `${when}: ${issue.message}` }));
}
