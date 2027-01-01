import { InteractionContextType, MessageFlags, SlashCommandBuilder } from "discord.js";
import { nextBirthdays, removeBirthday, showBirthday } from "@/modules/birthdays/answers";
import { openBirthdayForm } from "@/modules/birthdays/form";
import type { Command } from "@/types/discord";

// Only ever about yourself, for staff too.
export default {
  data: new SlashCommandBuilder()
    .setName("birthday")
    .setDescription("Tell this server when your birthday is")
    .setContexts(InteractionContextType.Guild)
    .addSubcommand((sub) => sub.setName("set").setDescription("Fill in the day and the month, no year"))
    .addSubcommand((sub) => sub.setName("remove").setDescription("Delete your birthday from this server"))
    .addSubcommand((sub) => sub.setName("show").setDescription("See what you filled in. Only you see the answer."))
    .addSubcommand((sub) => sub.setName("next").setDescription("See whose birthday comes next, if this server shows it")),
  async execute(interaction) {
    if (!interaction.inCachedGuild()) {
      await interaction.reply({ content: "This command only works in a server.", flags: MessageFlags.Ephemeral });
      return;
    }
    switch (interaction.options.getSubcommand()) {
      case "set":
        return openBirthdayForm(interaction);
      case "remove":
        return removeBirthday(interaction);
      case "next":
        return nextBirthdays(interaction);
      default:
        return showBirthday(interaction);
    }
  },
} satisfies Command;
