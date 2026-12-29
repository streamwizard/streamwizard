import type { DiscordPollAnswer } from "@repo/workflows/catalog/discord-polls";

const asText = (value: unknown): string => (typeof value === "string" ? value : "");

/** The stored answers, which may be half filled in, and at least `min` of them so there is always a box to type in. */
export function readAnswers(value: unknown, min: number): DiscordPollAnswer[] {
  const stored = Array.isArray(value) ? value : [];
  const answers = stored.map((answer: unknown) => {
    const { text, emoji } = (answer !== null && typeof answer === "object" ? answer : {}) as Record<string, unknown>;
    return { text: asText(text), emoji: asText(emoji) };
  });
  while (answers.length < min) answers.push({ text: "", emoji: "" });
  return answers;
}
