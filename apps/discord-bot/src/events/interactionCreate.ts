import { Events, MessageFlags } from "discord.js";
import { isContextMenuCommand, type BotEvent } from "../types/discord";
import { reportError } from "@repo/sentry";
import { isOwnGuild } from "@/lib/own-guild";
import { canRunCommand } from "../lib/permissions";
import { handleTicketInteraction } from "../lib/tickets";
import { handleSetupInteraction } from "@/lib/setup/setup-wizard";
import { handleBuiltButton, isBuiltButton } from "../lib/built-buttons";
import { handleVoiceInteraction, isVoiceInteraction } from "../lib/voice/buttons";
import { trackCommand } from "../lib/command-tracking";

export default {
  name: Events.InteractionCreate,
  async execute(interaction) {
    if (interaction.guildId && !isOwnGuild(interaction.guildId)) {
      if (interaction.isAutocomplete()) await interaction.respond([]);
      else await interaction.reply({ content: "This bot only works in the StreamWizard server.", flags: MessageFlags.Ephemeral });
      return;
    }

    if (interaction.isAutocomplete()) {
      const command = interaction.client.commands.get(interaction.commandName);
      try {
        if (command && !isContextMenuCommand(command)) await command.autocomplete?.(interaction);
      } catch (error) {
        reportError(error, "discord-bot commands: autocomplete", { command: interaction.commandName });
      }
      return;
    }

    // Ticket buttons, selects and modal submits route to their own handler (which does its
    // own error handling). Dispatched purely by customId, so they survive restarts.
    if (
      (interaction.isButton() || interaction.isStringSelectMenu() || interaction.isModalSubmit()) &&
      interaction.customId.startsWith("ticket:")
    ) {
      await handleTicketInteraction(interaction);
      return;
    }

    if ((interaction.isButton() || interaction.isAnySelectMenu()) && interaction.customId.startsWith("setup:")) {
      await handleSetupInteraction(interaction);
      return;
    }

    // Buttons on a temp voice channel's pinned message, and the Invite modal.
    if ((interaction.isButton() || interaction.isModalSubmit()) && isVoiceInteraction(interaction.customId)) {
      await handleVoiceInteraction(interaction);
      return;
    }

    // Buttons on messages from web-admin's message builder.
    if (interaction.isButton() && isBuiltButton(interaction.customId)) {
      await handleBuiltButton(interaction);
      return;
    }

    // Right-click entries ("Create ticket from message", ...). Same permission
    // layer as slash commands, keyed on the entry's name, spaces and all.
    if (interaction.isContextMenuCommand()) {
      const command = interaction.client.commands.get(interaction.commandName);
      if (!command || !isContextMenuCommand(command)) {
        reportError(new Error(`No context menu matching "${interaction.commandName}" was found`), "discord-bot commands: unknown", {
          command: interaction.commandName,
        });
        return;
      }
      const member = interaction.inCachedGuild() ? interaction.member : null;
      if (!(await canRunCommand(member, interaction.commandName))) {
        await interaction.reply({ content: "You don't have permission to use this.", flags: MessageFlags.Ephemeral });
        return;
      }
      try {
        await command.execute(interaction);
        void trackCommand(interaction, true);
      } catch (error) {
        void trackCommand(interaction, false);
        reportError(error, "discord-bot commands: execute", { command: interaction.commandName });
        const payload = { content: "Something went wrong with that.", flags: MessageFlags.Ephemeral } as const;
        if (interaction.replied || interaction.deferred) await interaction.followUp(payload).catch(() => {});
        else await interaction.reply(payload).catch(() => {});
      }
      return;
    }

    if (!interaction.isChatInputCommand()) return;

    const command = interaction.client.commands.get(interaction.commandName);
    if (!command || isContextMenuCommand(command)) {
      // Discord knows a command the bot doesn't — deploy-commands ran against a
      // different build, or a command file failed to load. The user just sees
      // the interaction hang.
      reportError(
        new Error(`No command matching "${interaction.commandName}" was found`),
        "discord-bot commands: unknown",
        {
          command: interaction.commandName,
        },
      );
      return;
    }

    const member = interaction.inCachedGuild() ? interaction.member : null;

    if (!(await canRunCommand(member, interaction.commandName))) {
      await interaction.reply({
        content: "You don't have permission to use this command.",
        flags: MessageFlags.Ephemeral,
      });
      return;
    }

    try {
      await command.execute(interaction);
      void trackCommand(interaction, true);
    } catch (error) {
      void trackCommand(interaction, false);
      reportError(error, "discord-bot commands: execute", { command: interaction.commandName });

      const payload = { content: "Something went wrong running that command.", flags: MessageFlags.Ephemeral } as const;
      if (interaction.replied || interaction.deferred) {
        await interaction.followUp(payload);
      } else {
        await interaction.reply(payload);
      }
    }
  },
} satisfies BotEvent<typeof Events.InteractionCreate>;
