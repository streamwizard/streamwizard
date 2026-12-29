import type { ChatInputCommandInteraction, RESTPostAPIApplicationCommandsJSONBody } from "discord.js";
import { MessageFlags } from "discord.js";
import type { SlashRoom } from "@repo/commands/slash";
import { COMMAND_TEXT_OPTION, commandReply, toDiscordCommand } from "@repo/workflows/catalog/discord-command";
import { commandUsed } from "@repo/workflows/events/discord";
import { COMMAND_TEXT_MAX } from "@repo/workflows/events/envelope";
import { answer, tell, TRY_LATER } from "@/modules/interactions/answers";
import { getServerAccess } from "@/modules/servers/access";
import { handIn, keepOpenFor } from "./hand-in";
import { happenedIn, tellMore } from "./interaction";
import { personMay, serverMay } from "./limits";
import { freshTriggers, knownTriggers, triggersIn, type LiveTriggers, type TriggerOf } from "./live-triggers";
import { workflowServer, type WorkflowServer } from "./server";

// The slash commands a streamer's workflows add to their servers.

const COMMAND = "discord.command_used";
type CommandTrigger = TriggerOf<typeof COMMAND>;

/** The command was in Discord's list a moment ago, but its workflow was switched off, or is over the limit of the plan. */
export const NOT_ON = "This command isn't switched on right now.";
export const TOO_MANY = "That's a lot at once. Try again in a minute.";

/**
 * A server's commands by name. Two workflows can get one name when both are
 * switched on at the same moment, and an account can have more than its plan
 * allows after a change of plan. The oldest ones count then.
 */
function commandsIn(server: WorkflowServer, triggers: LiveTriggers): Map<string, CommandTrigger> {
  const own = (triggers.get(server.userId) ?? []).filter(({ type }) => type === COMMAND).slice(0, server.maxCommands);
  const commands = new Map<string, CommandTrigger>();
  for (const trigger of triggersIn(server, triggers, COMMAND)) {
    if (own.includes(trigger) && !commands.has(trigger.config.commandName)) commands.set(trigger.config.commandName, trigger);
  }
  return commands;
}

/** The commands as Discord gets them, read again when they are more than a minute old or something was saved. Throws when that isn't possible. */
export async function discordCommandsOf(guildId: string): Promise<RESTPostAPIApplicationCommandsJSONBody[]> {
  const server = workflowServer(guildId, await getServerAccess(guildId));
  if (!server) return [];
  return [...commandsIn(server, await freshTriggers()).values()].map(({ config }) => toDiscordCommand(config, COMMAND_TEXT_MAX));
}

/** What the slash commands of workflows leave for the streamer's other ones, in this server. Throws when they can't be read. */
export async function roomBesideWorkflows(guildId: string, maxCommands: number): Promise<SlashRoom> {
  const server = workflowServer(guildId, await getServerAccess(guildId));
  if (!server) return { taken: new Set(), room: maxCommands };
  const triggers = await freshTriggers();
  const used = (triggers.get(server.userId) ?? []).filter(({ type }) => type === COMMAND).length;
  return { taken: new Set(commandsIn(server, triggers).keys()), room: Math.max(0, maxCommands - used) };
}

/** Somebody used a slash command that isn't one of our own. They get their answer first, whatever happens to the workflow. */
export const runWorkflowCommand = (interaction: ChatInputCommandInteraction): Promise<void> => keepOpenFor(run(interaction));

async function run(interaction: ChatInputCommandInteraction): Promise<void> {
  const { commandName, guildId } = interaction;
  const server = guildId === null ? null : workflowServer(guildId, await getServerAccess(guildId));
  const command = server && commandsIn(server, await knownTriggers()).get(commandName);
  if (!server || !command || !interaction.inCachedGuild()) return tell(interaction, NOT_ON);
  if (!personMay(server.guild.id, interaction.user.id)) return tell(interaction, TOO_MANY);
  if (!serverMay(server.guild.id, COMMAND)) return tell(interaction, TRY_LATER);

  const answered = await answer(() =>
    interaction.reply({ content: commandReply(command.config), flags: MessageFlags.Ephemeral, allowedMentions: { parse: [] } }),
  );
  if (answered === "too_late") return;
  const event = commandUsed({ ...happenedIn(server, interaction), command: commandName, text: interaction.options.getString(COMMAND_TEXT_OPTION) ?? "" });
  if (!(await handIn(server, event)) && answered === "yes") await tellMore(interaction, TRY_LATER);
}
