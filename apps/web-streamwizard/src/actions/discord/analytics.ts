"use server";

import { revalidatePath } from "next/cache";
import type { z } from "zod";
import { supabaseAdmin } from "@repo/supabase/next/admin";
import { saveCountedChannels } from "@repo/supabase/queries/discord/servers/analytics";
import { ActionError } from "@/lib/action-error";
import { toCsv } from "@/lib/csv";
import { analyticsRange, analyticsView } from "@/lib/discord/analytics/periods";
import { discordServerPath } from "@/lib/discord/pages";
import { discordServerSchema } from "@/schemas/discord";
import { channelDaysSchema, downloadAnalyticsSchema, saveAnalyticsSchema, startAnalyticsSchema } from "@/schemas/discord/analytics";
import { loadCountableChannels } from "@/server/discord/analytics/channels";
import { exportAnalytics } from "@/server/discord/analytics/export";
import { type ChannelPoint, loadChannelDays, loadToday, type TodayAnalytics } from "@/server/discord/analytics/load";
import { type DiscordActionResult, discordServerAction } from "@/server/discord/servers/action";
import { saveDiscordSettings } from "@/server/discord/servers/save-settings";

/** Starts counting how busy a server is, with the clock of whoever starts it. */
export async function startDiscordAnalytics(input: z.input<typeof startAnalyticsSchema>): Promise<DiscordActionResult> {
  return discordServerAction(
    input,
    { schema: startAnalyticsSchema, tag: "discord.analytics-start", failed: "Couldn't start counting. Try again in a minute." },
    async ({ settings }, { guildId, timeZone }) => {
      await saveDiscordSettings(settings, { analytics_enabled: true, analytics_time_zone: timeZone });
      revalidatePath(discordServerPath(guildId));
      return {};
    },
  );
}

/** Stops counting. What was counted stays. */
export async function stopDiscordAnalytics(input: z.input<typeof discordServerSchema>): Promise<DiscordActionResult> {
  return discordServerAction(
    input,
    { schema: discordServerSchema, tag: "discord.analytics-stop", failed: "Couldn't stop counting. Try again in a minute." },
    async ({ settings }, { guildId }) => {
      await saveDiscordSettings(settings, { analytics_enabled: false });
      revalidatePath(discordServerPath(guildId));
      return {};
    },
  );
}

/** Saves which channels count from now on, and whose clock the days and hours are on. */
export async function saveDiscordAnalytics(input: z.input<typeof saveAnalyticsSchema>): Promise<DiscordActionResult> {
  return discordServerAction(
    input,
    { schema: saveAnalyticsSchema, tag: "discord.analytics-save", failed: "Couldn't save that. Try again in a minute." },
    async ({ server, settings }, { guildId, timeZone, channels }) => {
      const picked = Object.entries(channels);
      if (picked.length > 0) {
        const answer = await loadCountableChannels(server, settings);
        if (answer.status === "unread") throw new ActionError(answer.text);
        const known = new Set(answer.channels.map(({ id }) => id));
        if (picked.some(([id]) => !known.has(id))) throw new ActionError("One of those channels was deleted in Discord. Reload the page and try again.");
      }
      await saveCountedChannels(supabaseAdmin, guildId, new Map(picked));
      // Also when only the channels changed: this tells the bot.
      await saveDiscordSettings(settings, { analytics_time_zone: timeZone });
      revalidatePath(discordServerPath(guildId));
      return {};
    },
  );
}

/** Today's numbers again, for a page that is open while something happens. */
export async function readDiscordToday(input: z.input<typeof discordServerSchema>): Promise<DiscordActionResult<{ today: TodayAnalytics }>> {
  return discordServerAction(
    input,
    { schema: discordServerSchema, tag: "discord.analytics-today", failed: "Couldn't load the numbers of today." },
    async ({ settings }, { guildId }) => ({ today: await loadToday(guildId, settings.analytics_time_zone) }),
  );
}

/** The days of one channel, for its window. */
export async function readDiscordChannelDays(input: z.input<typeof channelDaysSchema>): Promise<DiscordActionResult<{ points: ChannelPoint[] }>> {
  return discordServerAction(
    input,
    { schema: channelDaysSchema, tag: "discord.analytics-channel", failed: "Couldn't load the numbers of this channel. Try again in a minute." },
    async ({ settings }, { guildId, channelId, range }) => ({
      points: await loadChannelDays(guildId, channelId, analyticsRange(range), settings.analytics_time_zone),
    }),
  );
}

/** The totals on the page as a CSV file, for a spreadsheet or a sponsor. */
export async function downloadDiscordAnalytics(input: z.input<typeof downloadAnalyticsSchema>): Promise<DiscordActionResult<{ name: string; csv: string }>> {
  return discordServerAction(
    input,
    { schema: downloadAnalyticsSchema, tag: "discord.analytics-download", failed: "Couldn't make the file. Try again in a minute." },
    async (access, { view, kind, separator }) => {
      // The page shows no numbers then either.
      if (!access.settings.analytics_enabled) throw new ActionError("Counting is off for this server. Reload the page.");
      const { name, rows } = await exportAnalytics(access, analyticsView(view), kind);
      return { name, csv: toCsv(rows, separator) };
    },
  );
}
