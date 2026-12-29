import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  ComponentType,
  InteractionContextType,
  MessageFlags,
  SlashCommandBuilder,
  type ChatInputCommandInteraction,
} from "discord.js";
import { reportError } from "@repo/sentry";
import { supabase } from "@repo/supabase";
import { isOptedOutOfActivity } from "@repo/supabase/queries/discord/activity";
import type { Command } from "@/types/discord";
import { eraseMemberActivity, resumeMemberActivity } from "@/lib/activity/member-privacy";
import { expireReply } from "@/lib/ephemeral";
import { isOwnServer } from "@/modules/servers/access";

const WHAT_A_STREAMERS_SERVER_SAVES =
  "The people who run this server count how active members are: how many messages you send, how many reactions you give and how long you talk in voice, per day. " +
  "What you write is never saved, and neither is the channel.\n\n" +
  "They see it on their StreamWizard dashboard, you see it with `/rank`, and it can be on the list of `/leaderboard`. " +
  "It goes after 90 days, when you leave this server, or right away with `/privacy delete`.";

// How long the member has to press "Delete my stats" before the prompt lapses.
const CONFIRM_TIMEOUT_MS = 60_000;

const WHAT_WE_TRACK =
  "StreamWizard counts how many messages you send, how many reactions you give and get, and how long you spend in voice, per day. " +
  "It never stores what you write. The counts feed `/rank`, `/leaderboard` and `/recap`.\n\n" +
  "They're kept until you leave this server or delete them with `/privacy delete`. Both erase them for this server right away.";

async function showInfo(interaction: ChatInputCommandInteraction, guildId: string): Promise<void> {
  const optedOut = await isOptedOutOfActivity(supabase, guildId, interaction.user.id);
  const status = optedOut
    ? "You're opted out here, so nothing is counted for you. Run `/privacy resume` to switch it back on."
    : "You're being counted here. Run `/privacy delete` to erase your stats and stop the counting.";
  const whatIsSaved = (await isOwnServer(guildId)) ? WHAT_WE_TRACK : WHAT_A_STREAMERS_SERVER_SAVES;
  await interaction.reply({ content: `${whatIsSaved}\n\n${status}`, flags: MessageFlags.Ephemeral });
  expireReply(interaction);
}

async function confirmDelete(interaction: ChatInputCommandInteraction, guildId: string): Promise<void> {
  const row = new ActionRowBuilder<ButtonBuilder>().addComponents(
    new ButtonBuilder().setCustomId("privacy:delete").setLabel("Delete my stats").setStyle(ButtonStyle.Danger),
    new ButtonBuilder().setCustomId("privacy:cancel").setLabel("Cancel").setStyle(ButtonStyle.Secondary)
  );
  const prompt = await interaction.reply({
    content:
      "This erases your messages, reactions and voice time in this server and stops counting them. " +
      "Your numbers start from zero and you drop off the leaderboard. This can't be undone.",
    components: [row],
    flags: MessageFlags.Ephemeral,
    withResponse: true,
  });

  const message = prompt.resource?.message;
  const press = await message
    ?.awaitMessageComponent({
      componentType: ComponentType.Button,
      filter: (i) => i.user.id === interaction.user.id,
      time: CONFIRM_TIMEOUT_MS,
    })
    .catch(() => null);

  if (!press) {
    await interaction.editReply({ content: "Nothing deleted. The prompt timed out.", components: [] });
    expireReply(interaction);
    return;
  }
  if (press.customId !== "privacy:delete") {
    await press.update({ content: "Nothing deleted.", components: [] });
    expireReply(interaction);
    return;
  }

  await press.update({ content: "Deleting…", components: [] });
  try {
    await eraseMemberActivity(guildId, interaction.user.id, { optOut: true });
  } catch (error) {
    reportError(error, "activity.privacy-delete", { guildId });
    await interaction.editReply("Couldn't delete your stats. Try again in a minute.");
    expireReply(interaction);
    return;
  }
  await interaction.editReply(
    "Done. Your stats in this server are gone and nothing new is counted. Changed your mind? Run `/privacy resume`."
  );
  expireReply(interaction);
}

async function resume(interaction: ChatInputCommandInteraction, guildId: string): Promise<void> {
  await resumeMemberActivity(guildId, interaction.user.id);
  await interaction.reply({
    content: "You're back in. Messages, reactions and voice time count again from now on.",
    flags: MessageFlags.Ephemeral,
  });
  expireReply(interaction);
}

export default {
  data: new SlashCommandBuilder()
    .setName("privacy")
    .setDescription("See what activity is tracked about you, or delete it")
    .setContexts(InteractionContextType.Guild)
    .addSubcommand((sub) => sub.setName("info").setDescription("What the bot tracks about you and how to delete it"))
    .addSubcommand((sub) => sub.setName("delete").setDescription("Erase your activity stats here and stop tracking you"))
    .addSubcommand((sub) => sub.setName("resume").setDescription("Start tracking your activity here again")),
  async execute(interaction) {
    if (!interaction.guildId) {
      await interaction.reply({ content: "This command only works in a server.", flags: MessageFlags.Ephemeral });
      return;
    }

    switch (interaction.options.getSubcommand()) {
      case "delete":
        await confirmDelete(interaction, interaction.guildId);
        return;
      case "resume":
        await resume(interaction, interaction.guildId);
        return;
      default:
        await showInfo(interaction, interaction.guildId);
    }
  },
} satisfies Command;
