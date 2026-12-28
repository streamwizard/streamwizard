import { templatePaths } from "@repo/workflows/variables/resolve";
import { stateKeyOf } from "@repo/workflows/variables/state-paths";

/**
 * The values an answer can have, written like in a workflow: `{{ event.name }}`.
 * Next to these: `{{ state.deaths }}` for a saved value of the channel and
 * `{{ viewer.points }}` for one of the person who uses the command.
 */
export type CommandValue = {
  path: string;
  label: string;
  /** Only known about a Twitch account, so somebody in Discord has to connect theirs first. */
  needsTwitchAccount?: true;
  /** For the example in the dashboard. */
  sample: string;
};

export const COMMAND_VALUES: readonly CommandValue[] = [
  { path: "event.name", label: "Name", sample: "Alex" },
  { path: "event.text", label: "Text after the command", sample: "hello" },
  { path: "event.channel", label: "Your channel name", sample: "YourChannel" },
  { path: "event.uptime", label: "How long you're live", sample: "2 hours, 14 minutes" },
  { path: "event.title", label: "Stream title", sample: "Chill evening stream" },
  { path: "event.game", label: "Game", sample: "Minecraft" },
  { path: "event.twitch_name", label: "Twitch name", needsTwitchAccount: true, sample: "alex_plays" },
  { path: "event.follow_time", label: "Follow time", needsTwitchAccount: true, sample: "1 year, 3 months" },
  { path: "event.account_age", label: "Age of their Twitch account", needsTwitchAccount: true, sample: "4 years, 2 months" },
  { path: "global.random_number", label: "Random number (1 to 100)", sample: "42" },
];

/** What a default command knows on top of that (builtins.ts). */
export const EXTRA_VALUES = {
  commands: { path: "event.commands", label: "Your commands", sample: "!discord !uptime" },
  target: { path: "event.target", label: "The other streamer", sample: "OtherStreamer" },
  target_link: { path: "event.target_link", label: "Link to their channel", sample: "twitch.tv/otherstreamer" },
  target_game: { path: "event.target_game", label: "Their last game", sample: "Minecraft" },
  clip: { path: "event.clip", label: "Link to the clip", sample: "clips.twitch.tv/FunnyClip" },
} as const satisfies Record<string, CommandValue>;

/** Paths in a text that no command knows, for the check on save. */
export function unknownValues(text: string, extra: readonly CommandValue[]): string[] {
  const known = new Set([...COMMAND_VALUES, ...extra].map(({ path }) => path));
  return templatePaths(text).filter((path) => !known.has(path) && !stateKeyOf(path));
}

/** The values in a text for which the bot has to know who somebody is on Twitch. */
export function valuesThatNeedTwitch(text: string): string[] {
  const needs = new Map(COMMAND_VALUES.filter((value) => value.needsTwitchAccount).map(({ path, label }) => [path, label]));
  const labels = templatePaths(text).flatMap((path) => {
    const saved = stateKeyOf(path);
    if (saved) return saved.root === "viewer" ? ["a saved value per viewer"] : [];
    return needs.get(path) ?? [];
  });
  return [...new Set(labels)];
}
