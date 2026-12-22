import type { ChallengeSetting } from "@repo/cms";

// Pure: what the Commands and Settings sections of a challenge page show and
// copy. A command's arguments (`[letter]`, `<value>`) are placeholders: they
// render muted and stay off the clipboard, so a paste leaves the cursor right
// where the player types the value.

export interface CommandPart {
  text: string;
  /** A placeholder like `[letter]` or `<value>`. */
  arg: boolean;
}

export interface SettingGroup {
  category: string;
  settings: ChallengeSetting[];
}

const ARG = /(\[[^\]]*\]|<[^>]*>)/;

/** "/challenge skip [letter]" -> "/challenge skip " and the placeholder "[letter]". */
export function commandParts(command: string): CommandPart[] {
  return command
    .split(ARG)
    .map((text, index) => ({ text, arg: index % 2 === 1 }))
    .filter((part) => part.text !== "");
}

/** What the copy button puts on the clipboard: the command up to its first placeholder. */
export function commandCopyText(command: string): string {
  const match = ARG.exec(command);
  return match ? command.slice(0, match.index).replace(/\s+$/, " ") : command;
}

/** The line that changes a setting in game: "/challenge set round play-seconds <value>". */
export function settingCommand(setting: Pick<ChallengeSetting, "category" | "name">, value = "<value>"): string {
  return `/challenge set ${setting.category} ${setting.name} ${value}`;
}

/**
 * A real line to show as an example: "/challenge set round play-seconds 60".
 * Null when the default isn't a single word you could type.
 */
export function settingExample(setting: ChallengeSetting): string | null {
  const value = setting.default.replace(/`/g, "").trim();
  if (!value || /\s/.test(value)) return null;
  return settingCommand(setting, value);
}

/** Settings grouped by category. Categories and the settings in them keep the README order. */
export function groupSettings(settings: ChallengeSetting[]): SettingGroup[] {
  const groups = new Map<string, ChallengeSetting[]>();
  for (const setting of settings) {
    const group = groups.get(setting.category);
    if (group) group.push(setting);
    else groups.set(setting.category, [setting]);
  }
  return [...groups].map(([category, items]) => ({ category, settings: items }));
}

/** "round" -> "Round", for the category tabs. */
export function categoryLabel(category: string): string {
  return category.charAt(0).toUpperCase() + category.slice(1);
}
