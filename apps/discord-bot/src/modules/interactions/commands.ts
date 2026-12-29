import type { ChatInputCommandInteraction, ContextMenuCommandInteraction } from "discord.js";
import { MessageFlags } from "discord.js";
import { trackDiscordCommand } from "@repo/metrics";
import { reportError } from "@repo/sentry";
import { trackCommand } from "@/lib/command-tracking";
import { canRunCommand } from "@/lib/permissions";
import { runSlashCommand } from "@/modules/chat-commands/answer";
import { FEATURES } from "@/modules/features";
import type { ServerAccess } from "@/modules/servers/access";
import { worksIn } from "@/modules/servers/feature";
import { runWorkflowCommand } from "@/modules/workflows/commands";
import { isContextMenuCommand, type AnyCommand } from "@/types/discord";
import { tell, TRY_AGAIN } from "./answers";

/** Whether a server has a command: a slash command or a right-click entry, by its name. */
export function hasCommand(access: ServerAccess, name: string): boolean {
  const feature = FEATURES.find(({ commands, finishingCommands }) => commands?.includes(name) || finishingCommands?.includes(name));
  if (!feature) return access.kind === "own";
  return worksIn(feature, access, feature.finishingCommands?.includes(name));
}

type CommandInteraction = ChatInputCommandInteraction | ContextMenuCommandInteraction;

interface CommandWords {
  notAllowed: string;
  failed: string;
}

/** Finds the command and gives back what runs it. Null when the bot doesn't have it (anymore). */
function findCommand(interaction: CommandInteraction, command: AnyCommand | undefined): (() => Promise<void> | void) | null {
  if (!command) return null;
  if (interaction.isChatInputCommand()) return isContextMenuCommand(command) ? null : () => command.execute(interaction);
  return isContextMenuCommand(command) ? () => command.execute(interaction) : null;
}

/**
 * Runs a slash command or a right-click entry, when the member's roles allow
 * it. `access` is null in a DM.
 */
export async function runCommand(interaction: CommandInteraction, access: ServerAccess | null): Promise<void> {
  const isSlash = interaction.isChatInputCommand();
  const words: CommandWords = isSlash
    ? { notAllowed: "You don't have permission to use this command.", failed: "Something went wrong running that command." }
    : { notAllowed: "You don't have permission to use this.", failed: "Something went wrong with that." };

  const run = findCommand(interaction, interaction.client.commands.get(interaction.commandName));
  if (!run) {
    // Discord knows a command the bot doesn't: a different build of the bot set
    // it, or a command file failed to load. The user just sees the interaction
    // hang.
    const kind = isSlash ? "command" : "context menu";
    reportError(new Error(`No ${kind} matching "${interaction.commandName}" was found`), "discord-bot commands: unknown", {
      command: interaction.commandName,
    });
    return;
  }

  let isAllowed: boolean;
  try {
    isAllowed = await canRunCommand(interaction.inCachedGuild() ? interaction.member : null, interaction.commandName);
  } catch (error) {
    reportError(error, "permissions.load-role-config", { guildId: interaction.guildId, commandName: interaction.commandName });
    await interaction.reply({ content: TRY_AGAIN, flags: MessageFlags.Ephemeral });
    return;
  }
  if (!isAllowed) {
    await interaction.reply({ content: words.notAllowed, flags: MessageFlags.Ephemeral });
    return;
  }

  // Our own analytics are about our own server and DMs, not about who does what in a streamer's server.
  const started = performance.now();
  const track = (ok: boolean) => {
    // Totals of every server together: the name of the command and how it went.
    trackDiscordCommand({ command: interaction.commandName, ok, durationMs: performance.now() - started });
    if (access === null || access.kind === "own") void trackCommand(interaction, ok);
  };
  try {
    await run();
    track(true);
  } catch (error) {
    track(false);
    reportError(error, "discord-bot commands: execute", { command: interaction.commandName });
    const payload = { content: words.failed, flags: MessageFlags.Ephemeral } as const;
    await (interaction.replied || interaction.deferred ? interaction.followUp(payload) : interaction.reply(payload)).catch(() => {});
  }
}

/** Every command a streamer made counts as this one: their names are theirs, and there is no end to them. */
const STREAMER_COMMAND = "streamer-command";

/** Runs a slash command of the streamer: one they made for chat, or one a workflow of theirs added. */
export async function runCommandOfStreamer(interaction: ChatInputCommandInteraction): Promise<void> {
  const started = performance.now();
  const track = (ok: boolean) => trackDiscordCommand({ command: STREAMER_COMMAND, ok, durationMs: performance.now() - started });
  try {
    if (!(await runSlashCommand(interaction))) await runWorkflowCommand(interaction);
    track(true);
  } catch (error) {
    track(false);
    reportError(error, "discord-bot commands: streamer", { guildId: interaction.guildId });
    await tell(interaction, TRY_AGAIN);
  }
}
