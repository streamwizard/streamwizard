import { BIRTHDAY_BUTTON_LABEL } from "./buttons";
import type { MessageIssue } from "./limits";
import { fillWithMention, validateFilled } from "./mention-text";
import { type BuiltMessage, builtMessageSchema, MESSAGE_VERSION } from "./schema";
import { escapeMarkdown } from "./text";
import { BIRTHDAY_VARIABLES, mapMessageTexts, type TextSpot } from "./variables";

// Fills in the message on somebody's birthday. One message is for everybody
// whose day it is, so {birthdays} is a list. See mention-text.ts for what in it
// can ping.

export interface BirthdayFacts {
  /** At least one, first on top. */
  people: { id: string; name: string }[];
  serverName: string;
}

/** How many are named in a text. The others are a number, and still get their role. */
export const BIRTHDAY_NAMES_MAX = 25;
/** Titles and banners are short. */
const PLAIN_NAMES_MAX = 3;

/** "A", "A and B", "A, B and C", and "A, B and 4 others" past the most. */
export function nameList(names: readonly string[], max: number): string {
  const shown = names.slice(0, max);
  const others = names.length - shown.length;
  const parts = others > 0 ? [...shown, `${others.toLocaleString("en-US")} ${others === 1 ? "other" : "others"}`] : shown;
  const last = parts.at(-1) ?? "";
  return parts.length > 1 ? `${parts.slice(0, -1).join(", ")} and ${last}` : last;
}

/** Everybody a text names, as {birthdays} puts it there. */
export function birthdayMentions({ people }: BirthdayFacts): { line: string; ids: string[] } {
  const mentions = people.map(({ id }) => `<@${id}>`);
  return { line: nameList(mentions, BIRTHDAY_NAMES_MAX), ids: people.slice(0, BIRTHDAY_NAMES_MAX).map(({ id }) => id) };
}

/** What goes up until the streamer writes their own. Blurple, like Discord's own messages (docs/branding.md). Parsed, so it is in the order a saved one has. */
export const DEFAULT_BIRTHDAY: BuiltMessage = builtMessageSchema.parse({
  version: MESSAGE_VERSION,
  themeId: "classic-blurple",
  elements: [
    {
      id: "birthday",
      type: "embed",
      title: "Happy birthday! 🎂",
      description: "It's the birthday of {birthdays} today. Have a great one!",
      color: 0x5865f2,
      fields: [],
      footer: "",
    },
    { id: "more", type: "buttons", buttons: [{ id: "add", kind: "birthday", label: BIRTHDAY_BUTTON_LABEL, style: "secondary" }] },
  ],
} satisfies BuiltMessage);

export function fillBirthdayText(text: string, facts: BirthdayFacts, spot: TextSpot = "rich"): string {
  const { people, serverName } = facts;
  // Plain text would show the backslashes that keep a name's markdown out of the others.
  const shown = (name: string) => (spot === "plain" ? name : escapeMarkdown(name));
  return fillWithMention(
    text,
    {
      key: "birthdays",
      mention: birthdayMentions(facts).line,
      name: nameList(
        people.map(({ name }) => shown(name)),
        PLAIN_NAMES_MAX,
      ),
      values: { server: shown(serverName) },
    },
    spot,
  );
}

/** The whole message filled in. */
export const resolveBirthday = (message: BuiltMessage, facts: BirthdayFacts): BuiltMessage =>
  mapMessageTexts(message, (text, spot) => fillBirthdayText(text, facts, spot));

/** A whole day of long names. An emoji, like an escaped character, counts for two. */
const LONGEST_DAY = Array.from({ length: 9999 }, () => ({ id: "9".repeat(20), name: "😀".repeat(32) }));

/** Everything wrong with a birthday message, for the save: one that only fits short names would fail on somebody's birthday. */
export const validateBirthday = (message: BuiltMessage, serverName: string): MessageIssue[] =>
  validateFilled(message, BIRTHDAY_VARIABLES, () => resolveBirthday(message, { people: LONGEST_DAY, serverName }), "With a lot of long names filled in");
