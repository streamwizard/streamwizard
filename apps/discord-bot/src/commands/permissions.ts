import { EmbedBuilder, InteractionContextType, MessageFlags, PermissionFlagsBits, SlashCommandBuilder } from "discord.js";
import { WIZARD_PURPLE } from "@repo/discord-message";
import { supabase } from "@repo/supabase";
import { addCommandRole, getCommandRoles, getGuildCommandPermissions, removeCommandRole } from "@repo/supabase/queries/discord/discord";
import type { Command } from "../types/discord";
import { restrictedCommands, rolesOfCommand } from "../lib/permission-list";
import { invalidateCommandPermissionCache } from "../lib/permissions";
import { hasCommand } from "@/modules/interactions/commands";
import { getServerAccess } from "@/modules/servers/access";

// In an embed there is room for twice as much text as in a plain message.
const listEmbed = (text: string) => new EmbedBuilder().setColor(WIZARD_PURPLE).setDescription(text);

export default {
  data: new SlashCommandBuilder()
    .setName("permissions")
    .setDescription("Restrict which roles can use a command in this server")
    // Hides the command from members without Manage Server in their client.
    // The actual enforcement is the server-owner check in execute() below —
    // Discord has no "owner" permission flag to set here.
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
    .setContexts(InteractionContextType.Guild)
    .addSubcommand((sub) =>
      sub
        .setName("set")
        .setDescription("Allow a role to use a command")
        .addStringOption((opt) =>
          opt.setName("command").setDescription("Command name, e.g. status").setRequired(true).setAutocomplete(true)
        )
        .addRoleOption((opt) => opt.setName("role").setDescription("Role allowed to use it").setRequired(true))
    )
    .addSubcommand((sub) =>
      sub
        .setName("remove")
        .setDescription("Remove a role's access to a command")
        .addStringOption((opt) => opt.setName("command").setDescription("Command name").setRequired(true).setAutocomplete(true))
        .addRoleOption((opt) => opt.setName("role").setDescription("Role to remove").setRequired(true))
    )
    .addSubcommand((sub) =>
      sub
        .setName("view")
        .setDescription("Show role restrictions for a command")
        .addStringOption((opt) =>
          opt.setName("command").setDescription("Command name (omit to see all)").setRequired(false).setAutocomplete(true)
        )
    ),
  async autocomplete(interaction) {
    const focused = interaction.options.getFocused().toLowerCase();
    const access = interaction.guildId ? await getServerAccess(interaction.guildId) : null;
    const choices = [...interaction.client.commands.keys()]
      .filter((name) => name.toLowerCase().includes(focused) && access !== null && hasCommand(access, name))
      .slice(0, 25)
      .map((name) => ({ name, value: name }));

    await interaction.respond(choices);
  },
  async execute(interaction) {
    if (!interaction.inCachedGuild()) {
      await interaction.reply({ content: "This command can only be used in a server.", flags: MessageFlags.Ephemeral });
      return;
    }

    // Discord has no "owner" permission flag, so this can't be expressed via
    // setDefaultMemberPermissions — it has to be checked here instead.
    if (interaction.user.id !== interaction.guild.ownerId) {
      await interaction.reply({
        content: "Only the server owner can manage command permissions.",
        flags: MessageFlags.Ephemeral,
      });
      return;
    }

    const subcommand = interaction.options.getSubcommand();
    const typed = interaction.options.getString("command");
    // Right-click entries have capitals in their name, slash commands never do.
    const commandName = [...interaction.client.commands.keys()].find((name) => name.toLowerCase() === typed?.toLowerCase());

    if (typed !== null && !(commandName && hasCommand(await getServerAccess(interaction.guildId), commandName))) {
      await interaction.reply({ content: `Unknown command \`/${typed}\`.`, flags: MessageFlags.Ephemeral });
      return;
    }

    if (subcommand === "set") {
      const role = interaction.options.getRole("role", true);
      await addCommandRole(supabase, interaction.guildId, commandName!, role.id);
      invalidateCommandPermissionCache(interaction.guildId, commandName!);

      await interaction.reply({
        content: `✅ <@&${role.id}> can now use \`/${commandName}\`.`,
        flags: MessageFlags.Ephemeral,
      });
      return;
    }

    if (subcommand === "remove") {
      const role = interaction.options.getRole("role", true);
      await removeCommandRole(supabase, interaction.guildId, commandName!, role.id);
      invalidateCommandPermissionCache(interaction.guildId, commandName!);

      await interaction.reply({
        content: `✅ Removed <@&${role.id}>'s access to \`/${commandName}\`.`,
        flags: MessageFlags.Ephemeral,
      });
      return;
    }

    // view
    if (commandName) {
      const rows = await getCommandRoles(supabase, interaction.guildId, commandName);
      if (rows.length === 0) {
        await interaction.reply({ content: `\`/${commandName}\` has no role restrictions — open to everyone.`, flags: MessageFlags.Ephemeral });
        return;
      }

      const roleIds = rows.map((row) => row.role_id);
      await interaction.reply({ embeds: [listEmbed(rolesOfCommand(commandName, roleIds))], flags: MessageFlags.Ephemeral });
      return;
    }

    const rows = await getGuildCommandPermissions(supabase, interaction.guildId);
    if (rows.length === 0) {
      await interaction.reply({ content: "No commands are role-restricted in this server.", flags: MessageFlags.Ephemeral });
      return;
    }

    const byCommand = new Map<string, string[]>();
    for (const row of rows) {
      byCommand.set(row.command_name, [...(byCommand.get(row.command_name) ?? []), row.role_id]);
    }

    await interaction.reply({ embeds: [listEmbed(restrictedCommands(byCommand))], flags: MessageFlags.Ephemeral });
  },
} satisfies Command;
