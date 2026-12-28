import { type DiscordCommandBody, RESERVED_COMMAND_NAMES, toDiscordCommand } from "@repo/workflows/catalog/discord-command";
import { templatePaths } from "@repo/workflows/variables/resolve";
import { builtinOf } from "./builtins";
import { worksOn } from "./match";
import { answerOf, type Command } from "./schema";

/** The longest text somebody can give with a slash command. */
const TEXT_MAX = 500;

/** What is left for commands next to the slash commands that workflows add. Workflows go first. */
export type SlashRoom = {
  /** Names that workflows have. */
  taken: ReadonlySet<string>;
  /** How many more the plan allows. */
  room: number;
};

/** Why a command has no "/" in Discord. It still works with "!". */
export type NoSlash = "reserved" | "workflow" | "full";

/** Which commands get a slash command, by their first name, and why the other ones don't. The bot and the dashboard both ask this. */
export function slashCommands(commands: readonly Command[], { taken, room }: SlashRoom): { shown: Command[]; without: Map<string, NoSlash> } {
  const shown: Command[] = [];
  const without = new Map<string, NoSlash>();
  for (const command of commands) {
    if (!worksOn(command, "discord")) continue;
    const name = command.names[0]!;
    if (RESERVED_COMMAND_NAMES.includes(name)) without.set(command.id, "reserved");
    else if (taken.has(name)) without.set(command.id, "workflow");
    else if (shown.length >= room) without.set(command.id, "full");
    else shown.push(command);
  }
  return { shown, without };
}

/** A command as Discord wants it. */
export function toSlashCommand(command: Command): DiscordCommandBody {
  const builtin = builtinOf(command.builtin);
  const name = command.names[0]!;
  const usesText = templatePaths(answerOf(command)).includes("event.text");
  return toDiscordCommand(
    {
      commandName: name,
      description: command.description || builtin?.description || `The ${name} command`,
      takesText: builtin?.takesText ?? (usesText || command.startsWorkflow ? "optional" : "no"),
      textHint: builtin?.textHint ?? "",
    },
    TEXT_MAX,
  );
}
