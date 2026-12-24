import type { DiscordProblemFeature, DiscordServerProblem } from "@repo/supabase/queries/discord/servers/problems";

const NO_DETAIL =
  "It didn't work the last time the bot tried. Check in Discord that the channel or role still exists, and that the bot may use it.";

/** What parts without a switch are called next to their problem. */
const WITHOUT_SWITCH: Partial<Record<DiscordProblemFeature, string>> = { messages: "Messages", commands: "Slash commands" };

/**
 * The problems of a feature as sentences, oldest first. Whoever reports a
 * problem writes the sentence, with what to do about it. Several channels or
 * roles with the same problem are one line here.
 */
export function problemTexts(problems: readonly DiscordServerProblem[], feature: DiscordProblemFeature): string[] {
  return [...new Set(problems.filter((problem) => problem.feature === feature).map(({ detail }) => detail ?? NO_DETAIL))];
}

/** The problems of what has no switch, with its name in front. */
export function otherProblemTexts(problems: readonly DiscordServerProblem[]): string[] {
  return Object.entries(WITHOUT_SWITCH).flatMap(([feature, label]) =>
    problemTexts(problems, feature as DiscordProblemFeature).map((text) => `${label}: ${text}`),
  );
}
