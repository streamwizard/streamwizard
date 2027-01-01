import {
  BIRTHDAY_VARIABLES,
  type BuiltMessage,
  type ElementPreset,
  mapMessageTexts,
  parseBuiltMessage,
  tokenize,
  type VariableDefinition,
} from "@repo/discord-message";
import { DEFAULT_BIRTHDAY } from "@repo/discord-message/birthday";
import { MESSAGE_PARTS } from "@/lib/discord/messages/starting-points";

/** Everybody in the channel sees it, so it stays short. */
export const BIRTHDAY_MAX_ELEMENTS = 5;

/** What can be added to the message: the same as to any other, without what gives a role. */
export const BIRTHDAY_PRESETS: ElementPreset[] = MESSAGE_PARTS.filter(({ id }) => id !== "roles" && id !== "role-menu");

const KEYS = BIRTHDAY_VARIABLES.map(({ key }) => key);

/** The variables, with this server's name in the preview. */
export const birthdayVariables = (serverName: string): VariableDefinition[] =>
  BIRTHDAY_VARIABLES.map((variable) => (variable.key === "server" ? { ...variable, sample: serverName } : variable));

/** Whether {birthdays} is in it. `inText`: only where Discord shows a mention, so not in a title or on a banner. */
export function namesTheBirthday(message: BuiltMessage, inText = false): boolean {
  let names = false;
  mapMessageTexts(message, (text, spot) => {
    names ||= (!inText || spot === "rich") && tokenize(text, KEYS).some((part) => part.type === "variable" && part.key === "birthdays");
    return text;
  });
  return names;
}

/** The message in the settings, or ours when none was saved. One we can't read counts as none, as it does for the bot. */
export const savedBirthday = (saved: unknown): BuiltMessage => parseBuiltMessage(saved) ?? DEFAULT_BIRTHDAY;

/** "9:00" for 9. */
export const hourLabel = (hour: number): string => `${hour}:00`;
