import { templatePaths } from "@repo/workflows/variables/resolve";
import { stateKeyOf } from "@repo/workflows/variables/state-paths";

/**
 * The values an answer can have, written like in a workflow: `{{ event.name }}`.
 * Next to these: `{{ state.deaths }}` for a saved value of the channel and
 * `{{ viewer.points }}` for one of the person who uses the command. Anything
 * that has to be looked up is for a workflow.
 */
export type CommandValue = {
  path: string;
  label: string;
  /** For the example in the dashboard. */
  sample: string;
};

export const COMMAND_VALUES: readonly CommandValue[] = [
  { path: "event.name", label: "Name", sample: "Alex" },
  { path: "event.text", label: "Text after the command", sample: "hello" },
  { path: "global.random_number", label: "Random number (1 to 100)", sample: "42" },
];

/** What a ready-made command knows on top of that (builtins.ts). */
export const EXTRA_VALUES = {
  commands: { path: "event.commands", label: "Your commands", sample: "!discord !lurk" },
} as const satisfies Record<string, CommandValue>;

/** Paths in a text that no command knows, for the check on save. */
export function unknownValues(text: string, extra: readonly CommandValue[]): string[] {
  const known = new Set([...COMMAND_VALUES, ...extra].map(({ path }) => path));
  return templatePaths(text).filter((path) => !known.has(path) && !stateKeyOf(path));
}
