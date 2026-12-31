import { ActionRowBuilder, ButtonBuilder, ButtonStyle, ChannelSelectMenuBuilder, ChannelType, EmbedBuilder } from "discord.js";
import { WIZARD_PURPLE } from "@repo/discord-message";
import { SETUP_IDS } from "@/lib/setup/setup-ids";

/** Discord's own limit for what a select menu can hold. */
const MENU_MAX = 25;

/** The untracked channels in the summary at the end. A list that is too long for the menu can be too long for that message too. */
export function untrackedChannelsLine(channelIds: string[]): string {
  if (channelIds.length === 0) return "none";
  if (channelIds.length > MENU_MAX) return `${channelIds.length} channels and categories`;
  return channelIds.map((id) => `<#${id}>`).join(", ");
}

export function stepActivityIgnoredChannels(currentChannelIds: string[]) {
  // The menu saves exactly what is picked in it. With a part of a longer list in it, the rest would be lost.
  const fits = currentChannelIds.length <= MENU_MAX;

  const embed = new EmbedBuilder()
    .setColor(WIZARD_PURPLE)
    .setTitle("StreamWizard Setup — Untracked Channels")
    .setDescription(
      fits
        ? "Pick any channels or categories to leave out of activity tracking — think `#bot-spam` or `#commands`. Messages, reactions, and voice time there won't count. Picking a category covers every channel in it.\n\nLeave it empty to track everything, then continue."
        : `${currentChannelIds.length} channels and categories are left out of activity tracking. That's more than fits in a menu here, so they stay as they are. Change the list in the web-admin dashboard under Discord, Server settings, Activity tracking.`,
    );

  const skip = new ButtonBuilder()
    .setCustomId(SETUP_IDS.activityIgnoredSkip)
    .setLabel("Continue")
    .setStyle(ButtonStyle.Secondary);
  const buttons = new ActionRowBuilder<ButtonBuilder>().addComponents(skip);

  if (!fits) return { embeds: [embed], components: [buttons] };

  const select = new ChannelSelectMenuBuilder()
    .setCustomId(SETUP_IDS.activityIgnoredChannels)
    .setPlaceholder("Select channels to ignore")
    .addChannelTypes(ChannelType.GuildText, ChannelType.GuildVoice, ChannelType.GuildCategory)
    .setMinValues(0)
    .setMaxValues(MENU_MAX);

  if (currentChannelIds.length > 0) {
    select.setDefaultChannels(...currentChannelIds);
  }

  return {
    embeds: [embed],
    components: [new ActionRowBuilder<ChannelSelectMenuBuilder>().addComponents(select), buttons],
  };
}
