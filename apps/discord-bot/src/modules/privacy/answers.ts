import { ActionRowBuilder, AttachmentBuilder, ButtonBuilder, ButtonStyle, type ButtonInteraction, type ChatInputCommandInteraction, MessageFlags } from "discord.js";
import { supabase } from "@repo/supabase";
import { getActivitySettings } from "@repo/supabase/queries/discord/activity";
import { readMemberData } from "@repo/supabase/queries/discord/member-data";
import { eraseMemberActivity, resumeMemberActivity } from "@/lib/activity/member-privacy";
import { expireReply } from "@/lib/ephemeral";
import { countsPeople } from "@/modules/analytics/where";
import { getServerAccess, type ServerAccess } from "@/modules/servers/access";
import { CONTACT, hasAnything, hasSomethingToDelete, type MemberPrivacy, privacyFile, privacyOverview } from "./overview";

// What /privacy and its buttons answer. Every answer is for the member alone,
// and a button only ever does something for whoever presses it. The buttons
// hold no state, so they also work after the bot was restarted.

type Asked = ChatInputCommandInteraction<"cached"> | ButtonInteraction<"cached">;

const button = (action: string, label: string, style: ButtonStyle) => new ButtonBuilder().setCustomId(`privacy:${action}`).setLabel(label).setStyle(style);
const row = (...buttons: ButtonBuilder[]) => (buttons.length > 0 ? [new ActionRowBuilder<ButtonBuilder>().addComponents(...buttons)] : []);

const DELETE = button("delete", "Delete and stop", ButtonStyle.Danger);
const RESUME = button("resume", "Count me again", ButtonStyle.Secondary);
const DOWNLOAD = button("download", "Download", ButtonStyle.Secondary);

const ASK_AGAIN = {
  content:
    "This deletes your messages, reactions and voice time in this server, and we stop counting them. Your birthday goes too, if you filled it in. " +
    "You start from zero and you're off the leaderboard. You can't undo this.\n\nTickets and roles stay.",
  embeds: [],
  components: row(button("delete-now", "Delete it all", ButtonStyle.Danger), button("cancel", "Cancel", ButtonStyle.Secondary)),
};
const said = (content: string) => ({ content, embeds: [], components: [] });

async function countsMembers(guildId: string, access: ServerAccess): Promise<boolean> {
  if (access.kind !== "own") return countsPeople(access);
  // Without settings our own server counts.
  return (await getActivitySettings(supabase, guildId))?.tracking_enabled ?? true;
}

async function readPrivacy({ guildId, user }: Asked): Promise<MemberPrivacy> {
  const access = await getServerAccess(guildId);
  const [counts, data] = await Promise.all([countsMembers(guildId, access), readMemberData(supabase, guildId, user.id)]);
  const optedOut = [...data].some(([{ key }, rows]) => key === "discord_activity_opt_outs" && rows.length > 0);
  return { own: access.kind === "own", counts, optedOut, data };
}

export async function showPrivacy(interaction: ChatInputCommandInteraction<"cached">): Promise<void> {
  await interaction.deferReply({ flags: MessageFlags.Ephemeral });
  const privacy = await readPrivacy(interaction);
  const buttons = [
    // Somebody who said no can have something again: they left and came back.
    ...(!privacy.optedOut || hasSomethingToDelete(privacy.data) ? [DELETE] : []),
    ...(privacy.optedOut ? [RESUME] : []),
    ...(hasAnything(privacy.data) ? [DOWNLOAD] : []),
  ];
  await interaction.editReply({ embeds: [privacyOverview(privacy)], components: row(...buttons) });
  expireReply(interaction);
}

export async function askToDelete(interaction: ChatInputCommandInteraction<"cached">): Promise<void> {
  await interaction.reply({ ...ASK_AGAIN, flags: MessageFlags.Ephemeral });
  expireReply(interaction);
}

/** Stays until the member closes it: they still have to save the file. */
export async function sendDownload(interaction: Asked): Promise<void> {
  await interaction.deferReply({ flags: MessageFlags.Ephemeral });
  const data = await readMemberData(supabase, interaction.guildId, interaction.user.id);
  if (!hasAnything(data)) {
    await interaction.editReply("There is nothing to download: we keep nothing about you in this server.");
    return;
  }
  const file = privacyFile(interaction.guild, interaction.user.id, data);
  if (!file) {
    await interaction.editReply(`There is too much for one file in Discord. Email ${CONTACT} and we'll send it to you.`);
    return;
  }
  await interaction.editReply({
    content: "This is what we keep about you in this server. Save the file now: it goes when you close this message.",
    files: [new AttachmentBuilder(file, { name: "streamwizard-my-data.json" })],
  });
}

const RESUMED = "You're back in. Messages, reactions and voice time count again from now on, where the server counts them.";

export async function resumeCounting(interaction: ChatInputCommandInteraction<"cached">): Promise<void> {
  await resumeMemberActivity(interaction.guildId, interaction.user.id);
  await interaction.reply({ content: RESUMED, flags: MessageFlags.Ephemeral });
  expireReply(interaction);
}

/** A press that fails is reported and answered where it comes in (modules/interactions/components.ts). */
export async function privacyButtons(interaction: ButtonInteraction): Promise<void> {
  if (!interaction.inCachedGuild()) return;
  const { guildId, user } = interaction;
  switch (interaction.customId) {
    case "privacy:delete":
      await interaction.update(ASK_AGAIN);
      return;
    case "privacy:delete-now":
      await interaction.deferUpdate();
      await eraseMemberActivity(guildId, user.id, { optOut: true });
      await interaction.editReply(said("Done. Your activity and your birthday in this server are gone, and nothing new is counted. Changed your mind? Use `/privacy resume`."));
      return;
    case "privacy:download":
      await sendDownload(interaction);
      return;
    case "privacy:resume":
      await interaction.deferUpdate();
      await resumeMemberActivity(guildId, user.id);
      await interaction.editReply(said(RESUMED));
      return;
    default:
      await interaction.update(said("Nothing deleted."));
  }
}
