import { InteractionContextType, MessageFlags, SlashCommandBuilder } from "discord.js";
import type { Command } from "@/types/discord";
import { askToDelete, resumeCounting, sendDownload, showPrivacy } from "@/modules/privacy/answers";

export default {
  data: new SlashCommandBuilder()
    .setName("privacy")
    .setDescription("See, download or delete what we keep about you here")
    .setContexts(InteractionContextType.Guild)
    .addSubcommand((sub) => sub.setName("info").setDescription("What we keep about you in this server. Only you see the answer."))
    .addSubcommand((sub) => sub.setName("download").setDescription("Get what we keep about you in this server as a file"))
    .addSubcommand((sub) => sub.setName("delete").setDescription("Delete your activity and birthday in this server, and stop the counting"))
    .addSubcommand((sub) => sub.setName("resume").setDescription("Let your activity in this server count again")),
  async execute(interaction) {
    if (!interaction.inCachedGuild()) {
      await interaction.reply({ content: "This command only works in a server.", flags: MessageFlags.Ephemeral });
      return;
    }
    switch (interaction.options.getSubcommand()) {
      case "delete":
        return askToDelete(interaction);
      case "download":
        return sendDownload(interaction);
      case "resume":
        return resumeCounting(interaction);
      default:
        return showPrivacy(interaction);
    }
  },
} satisfies Command;
