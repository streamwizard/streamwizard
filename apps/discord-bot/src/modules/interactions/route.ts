import type { AutocompleteInteraction, Interaction } from "discord.js";
import { reportError } from "@repo/sentry";
import { getServerAccess, type ServerAccess } from "@/modules/servers/access";
import { isContextMenuCommand } from "@/types/discord";
import { NOT_HERE, tell, TRY_AGAIN } from "./answers";
import { hasCommand, runCommand, runCommandOfStreamer } from "./commands";
import { handleComponent } from "./components";

async function suggest(interaction: AutocompleteInteraction): Promise<void> {
  const command = interaction.client.commands.get(interaction.commandName);
  try {
    if (command && !isContextMenuCommand(command)) await command.autocomplete?.(interaction);
  } catch (error) {
    reportError(error, "discord-bot commands: autocomplete", { command: interaction.commandName });
  }
}

/**
 * Where every command, button, menu and form comes in. What works where is up
 * to the features in modules/features.ts. What doesn't work in a server gets
 * one line that is the same for every reason, and nothing is saved.
 */
export async function routeInteraction(interaction: Interaction): Promise<void> {
  // A DM belongs to no server.
  let access: ServerAccess | null = null;
  if (interaction.guildId) {
    try {
      access = await getServerAccess(interaction.guildId);
    } catch (error) {
      reportError(error, "discord-bot interactions: read access", { guildId: interaction.guildId });
      if (interaction.isAutocomplete()) await interaction.respond([]);
      else await tell(interaction, TRY_AGAIN);
      return;
    }
  }

  if (interaction.isAutocomplete()) {
    if (access && !hasCommand(access, interaction.commandName)) await interaction.respond([]);
    else await suggest(interaction);
    return;
  }
  if (interaction.isChatInputCommand() || interaction.isContextMenuCommand()) {
    // Our own commands come first, so a streamer's command never gets the place of one.
    const isOurs = interaction.client.commands.has(interaction.commandName);
    if (!isOurs && access?.kind === "active" && interaction.isChatInputCommand()) await runCommandOfStreamer(interaction);
    else if (access && !hasCommand(access, interaction.commandName)) await tell(interaction, NOT_HERE);
    else await runCommand(interaction, access);
    return;
  }
  if (interaction.isButton() || interaction.isAnySelectMenu() || interaction.isModalSubmit()) {
    await handleComponent(interaction, access);
    return;
  }
  // A kind of interaction the bot has no use for.
  if (access && access.kind !== "own") await tell(interaction, NOT_HERE);
}
