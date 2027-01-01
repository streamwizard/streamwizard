import { z } from "zod";

/**
 * A slash command a workflow adds to the streamer's server: its rules, and
 * what Discord gets to see of it. The bot registers what `toDiscordCommand`
 * makes, so the check on save and the command in Discord can't differ.
 */

/** Longest reply the bot gives, and the most it says about a command. Discord's limits. */
const REPLY_MAX = 2000;
const DESCRIPTION_MAX = 100;

/** The option that takes the text someone types with the command. */
export const COMMAND_TEXT_OPTION = "text";
/** What the bot says at once, when nobody wrote a text for it. It can't say "done": the workflow only starts now. */
export const defaultReply = (commandName: string): string => `On it! /${commandName} is running.`;

/**
 * The bot's own slash commands. A workflow can't take one of these names, in
 * any server, also not one whose feature is off there: switching that feature
 * on later would take the name back. A new command in apps/discord-bot goes in
 * here too.
 */
export const RESERVED_COMMAND_NAMES: readonly string[] = [
  "birthday",
  "clear",
  "clip",
  "clips",
  "leaderboard",
  "link",
  "permissions",
  "ping",
  "privacy",
  "rank",
  "recap",
  "serverstats",
  "setup",
  "status",
  "streamwizard",
  "tag",
  "test-welcome",
  "ticket",
  "ticket-admin",
  "voice-ban",
  "voice-claim",
  "voice-clean",
  "voice-hide",
  "voice-invite",
  "voice-kick",
  "voice-limit",
  "voice-lock",
  "voice-owner",
  "voice-rename",
  "voice-rename-block",
  "voice-rename-unblock",
  "voice-reset",
  "voice-reveal",
  "voice-transfer",
  "voice-unban",
  "voice-unlock",
];

/** Discord's own rule for a slash command's name. */
const COMMAND_NAME = /^[-_'\p{L}\p{N}\p{sc=Deva}\p{sc=Thai}]{1,32}$/u;

/** A name without the "/" people type in front of it. */
export const CommandNameSchema = z
  .string()
  .trim()
  .overwrite((name) => name.replace(/^\/+\s*/, ""))
  .min(1)
  .refine((name) => name === "" || (COMMAND_NAME.test(name) && name === name.toLowerCase()), {
    message: "A command is one word in lower case, up to 32 characters: letters, numbers, - and _. Like vote.",
    abort: true,
  })
  .refine((name) => !RESERVED_COMMAND_NAMES.includes(name), "StreamWizard's own bot uses that name. Pick another one.");

/** The settings of the trigger that say what the command is. */
export const commandShape = {
  commandName: CommandNameSchema,
  description: z.string().trim().min(1).max(DESCRIPTION_MAX),
  takesText: z.enum(["no", "optional", "required"]).default("no"),
  textHint: z.string().trim().max(DESCRIPTION_MAX).default(""),
  reply: z.string().trim().max(REPLY_MAX).default(""),
};

type CommandSettings = { commandName: string; description: string; takesText: "no" | "optional" | "required"; textHint: string };

/** What the bot says back at once, seen only by who used the command. */
export function commandReply(config: { commandName: string; reply: string }): string {
  return config.reply || defaultReply(config.commandName);
}

export type DiscordCommandBody = {
  /** A slash command. */
  type: 1;
  name: string;
  description: string;
  /** Type 3 is a text. */
  options: { type: 3; name: string; description: string; required: boolean; max_length: number }[];
};

/** The command as Discord wants it. `maxText` is how much of the text an event holds. */
export function toDiscordCommand(config: CommandSettings, maxText: number): DiscordCommandBody {
  const option = {
    type: 3 as const,
    name: COMMAND_TEXT_OPTION,
    description: config.textHint || "Your text",
    required: config.takesText === "required",
    max_length: maxText,
  };
  return { type: 1, name: config.commandName, description: config.description, options: config.takesText === "no" ? [] : [option] };
}

/** One of an account's commands. `serverId` "" is all their servers. */
export type AccountCommand = { commandName: string; serverId: string };

/**
 * Why a command can't be switched on next to the other ones of the account
 * that are on, or null when it can. A server has room for one command of each
 * name; a workflow that is off has no command in Discord.
 */
export function commandProblem(command: AccountCommand, others: readonly AccountCommand[], maxCommands: number): string | null {
  const shareServer = (a: string, b: string) => a === "" || b === "" || a === b;
  if (others.some((other) => other.commandName === command.commandName && shareServer(other.serverId, command.serverId))) {
    return `Another workflow already has /${command.commandName}. Pick another name, or switch that one off first.`;
  }
  if (others.length >= maxCommands) {
    return `You can have ${maxCommands} slash ${maxCommands === 1 ? "command" : "commands"} on at a time. Switch another one off first.`;
  }
  return null;
}
