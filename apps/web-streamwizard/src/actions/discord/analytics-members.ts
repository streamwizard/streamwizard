"use server";

import { revalidatePath } from "next/cache";
import type { z } from "zod";
import { sendDiscordChannelMessage } from "@repo/discord-api";
import { ActionError } from "@/lib/action-error";
import { MEMBER_NOTICE } from "@/lib/discord/analytics/member-notice";
import { analyticsView } from "@/lib/discord/analytics/periods";
import { discordServerPath } from "@/lib/discord/pages";
import { discordServerSchema } from "@/schemas/discord";
import { leaderboardSchema, membersSchema, startMembersSchema } from "@/schemas/discord/analytics";
import { type LoadedMembers, loadMembers } from "@/server/discord/analytics/members";
import { type DiscordActionResult, discordServerAction } from "@/server/discord/servers/action";
import { checkPostChannel } from "@/server/discord/servers/checked-ids";
import { saveDiscordSettings } from "@/server/discord/servers/save-settings";

const NOT_ON = "Counting per member is off. Reload the page.";

/** Tells the members, and only then starts counting them one by one. The other way round nobody would know. */
export async function startDiscordMembers(input: z.input<typeof startMembersSchema>): Promise<DiscordActionResult> {
  return discordServerAction(
    input,
    { schema: startMembersSchema, tag: "discord.analytics-members-start", failed: "Couldn't start counting per member. Look in Discord if the message is there before you try again." },
    async ({ server, settings }, { guildId, channelId }) => {
      if (!settings.analytics_enabled) throw new ActionError("Start counting for your server first.");
      // Two clicks, or a second tab: the members were told already.
      if (settings.analytics_members_enabled) return {};
      await checkPostChannel(server, channelId);
      await sendDiscordChannelMessage(channelId, { content: MEMBER_NOTICE, allowed_mentions: { parse: [] } });
      await saveDiscordSettings(settings, { analytics_members_enabled: true });
      revalidatePath(discordServerPath(guildId));
      return {};
    },
  );
}

/** Stops counting per member. The database deletes what was counted, and the totals of the server stay. */
export async function stopDiscordMembers(input: z.input<typeof discordServerSchema>): Promise<DiscordActionResult> {
  return discordServerAction(
    input,
    { schema: discordServerSchema, tag: "discord.analytics-members-stop", failed: "Couldn't turn this off. Try again in a minute." },
    async ({ settings }, { guildId }) => {
      await saveDiscordSettings(settings, { analytics_members_enabled: false, analytics_leaderboard_enabled: false });
      revalidatePath(discordServerPath(guildId));
      return {};
    },
  );
}

/** Whether everybody in the server can ask for the list with /leaderboard. */
export async function setDiscordLeaderboard(input: z.input<typeof leaderboardSchema>): Promise<DiscordActionResult> {
  return discordServerAction(
    input,
    { schema: leaderboardSchema, tag: "discord.analytics-leaderboard", failed: "Couldn't save that. Try again in a minute." },
    async ({ settings }, { guildId, enabled }) => {
      if (!settings.analytics_members_enabled) throw new ActionError(NOT_ON);
      await saveDiscordSettings(settings, { analytics_leaderboard_enabled: enabled });
      revalidatePath(discordServerPath(guildId));
      return {};
    },
  );
}

/** The list again, for a page that is open while something happens. */
export async function readDiscordMembers(input: z.input<typeof membersSchema>): Promise<DiscordActionResult<{ loaded: LoadedMembers }>> {
  return discordServerAction(
    input,
    { schema: membersSchema, tag: "discord.analytics-members", failed: "Couldn't load the most active members." },
    async ({ settings }, { guildId, view }) => {
      if (!settings.analytics_members_enabled) throw new ActionError(NOT_ON);
      return { loaded: await loadMembers(guildId, analyticsView(view), settings.analytics_time_zone) };
    },
  );
}
