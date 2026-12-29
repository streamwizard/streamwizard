"use server";

import { revalidatePath } from "next/cache";
import type { z } from "zod";
import { supabaseAdmin } from "@repo/supabase/next/admin";
import {
  createAlertTarget,
  deleteAlertTarget,
  type DiscordAlertTarget,
  getAlertTarget,
  listAlertTargets,
  updateAlertTarget,
} from "@repo/supabase/queries/discord/servers/alerts";
import { clearProblems } from "@repo/supabase/queries/discord/servers/problems";
import { ActionError } from "@/lib/action-error";
import { discordServerPath } from "@/lib/discord/pages";
import { addAlertSchema, alertIdSchema, type AlertSettings, saveAlertSchema, switchAlertSchema, testAlertSchema } from "@/schemas/discord/alerts";
import { sendAlertTest } from "@/server/discord/alerts/send-test";
import { channelForTest, lookUpChannel } from "@/server/discord/alerts/twitch-channel";
import { type DiscordActionResult, discordServerAction } from "@/server/discord/servers/action";
import { checkPing, checkPostChannel } from "@/server/discord/servers/checked-ids";
import { saveDiscordSettings } from "@/server/discord/servers/save-settings";
import { countSend } from "@/server/discord/servers/send-limit";

const ALERT_GONE = "This alert was removed in the meantime. Reload the page to see what's left.";
const SAVE_FAILED = "Couldn't save that. Try again in a minute.";

const toRow = ({ channelId, text, ping, onEnd, sendToFollowers }: AlertSettings) => ({
  channel_id: channelId,
  text,
  ping,
  on_end: onEnd,
  send_to_followers: sendToFollowers,
});

async function findAlert(guildId: string, alertId: string): Promise<DiscordAlertTarget> {
  const found = await getAlertTarget(supabaseAdmin, guildId, alertId);
  if (!found) throw new ActionError(ALERT_GONE);
  return found;
}

/**
 * A new alert, for the streamer's own channel or somebody else's. The first one
 * of a server also switches alerts on: there is nothing else to set.
 */
export async function addDiscordAlert(input: z.input<typeof addAlertSchema>): Promise<DiscordActionResult<{ switchedOn: boolean }>> {
  return discordServerAction(
    input,
    { schema: addAlertSchema, tag: "discord.alert-add", failed: SAVE_FAILED },
    async ({ server, settings, broadcasterId: ownId }, { guildId, broadcasterId, ...alert }) => {
      await checkPostChannel(server, alert.channelId);
      await checkPing(server, alert.channelId, alert.ping);
      const channel = await lookUpChannel(server.user_id, broadcasterId);

      // Before the alert: if this fails, saving again starts from the same point.
      const switchedOn = !settings.alerts_enabled && (await listAlertTargets(supabaseAdmin, guildId)).length === 0;
      if (switchedOn) await saveDiscordSettings(settings, { alerts_enabled: true });

      const created = await createAlertTarget(supabaseAdmin, guildId, {
        broadcaster_id: broadcasterId,
        broadcaster_login: channel.login,
        broadcaster_name: channel.name,
        avatar_url: channel.avatarUrl,
        is_own: broadcasterId === ownId,
        enabled: true,
        ...toRow(alert),
      });
      if (!created) throw new ActionError(`This server already has an alert for ${channel.name}. Reload the page to see it.`);

      revalidatePath(discordServerPath(guildId), "layout");
      return { switchedOn };
    },
  );
}

/** Changes where an alert goes, what it says, who it pings or what happens to it after the stream. */
export async function saveDiscordAlert(input: z.input<typeof saveAlertSchema>): Promise<DiscordActionResult> {
  return discordServerAction(
    input,
    { schema: saveAlertSchema, tag: "discord.alert", failed: SAVE_FAILED },
    async ({ server }, { guildId, alertId, ...alert }) => {
      const current = await findAlert(guildId, alertId);
      // What was saved before was checked then. A channel or role that is gone
      // since shows as a problem, and doesn't stand in the way of a new text.
      const newChannel = alert.channelId !== current.channel_id;
      const newPing = alert.ping !== current.ping;
      if (newChannel) await checkPostChannel(server, alert.channelId);
      if (newChannel || newPing) await checkPing(server, alert.channelId, alert.ping);

      if (!(await updateAlertTarget(supabaseAdmin, guildId, alertId, toRow(alert)))) throw new ActionError(ALERT_GONE);
      // They were about the old channel or ping. What is still wrong comes back with the next alert.
      if (newChannel || newPing) await clearProblems(supabaseAdmin, { guildId, feature: "alerts", subjectId: alertId });
      revalidatePath(discordServerPath(guildId), "layout");
      return {};
    },
  );
}

/** Switches one alert on or off, and keeps what it is set to. */
export async function switchDiscordAlert(input: z.input<typeof switchAlertSchema>): Promise<DiscordActionResult> {
  return discordServerAction(
    input,
    { schema: switchAlertSchema, tag: "discord.alert-switch", failed: "Couldn't switch that alert. Try again in a minute." },
    async ({ server }, { guildId, alertId, enabled }) => {
      const current = await findAlert(guildId, alertId);
      if (enabled) await checkPostChannel(server, current.channel_id);
      if (!(await updateAlertTarget(supabaseAdmin, guildId, alertId, { enabled }))) throw new ActionError(ALERT_GONE);
      await clearProblems(supabaseAdmin, { guildId, feature: "alerts", subjectId: alertId });
      revalidatePath(discordServerPath(guildId), "layout");
      return {};
    },
  );
}

/** Removes an alert. Without any left there is nothing to post, so alerts go off with the last one. */
export async function removeDiscordAlert(input: z.input<typeof alertIdSchema>): Promise<DiscordActionResult> {
  return discordServerAction(
    input,
    { schema: alertIdSchema, tag: "discord.alert-remove", failed: "Couldn't remove that alert. Try again in a minute." },
    async ({ settings }, { guildId, alertId }) => {
      await deleteAlertTarget(supabaseAdmin, guildId, alertId);
      const left = await listAlertTargets(supabaseAdmin, guildId);
      if (left.length === 0 && settings.alerts_enabled) await saveDiscordSettings(settings, { alerts_enabled: false });
      revalidatePath(discordServerPath(guildId), "layout");
      return {};
    },
  );
}

/** Posts the alert now, as it stands in the form, saved or not. It pings nobody. */
export async function testDiscordAlert(input: z.input<typeof testAlertSchema>): Promise<DiscordActionResult<{ channelName: string }>> {
  return discordServerAction(
    input,
    { schema: testAlertSchema, tag: "discord.alert-test", failed: "Couldn't send the test. Try again in a minute." },
    async ({ server }, { guildId, broadcasterId, channelId, text }) => {
      countSend(guildId);
      const { name: channelName } = await checkPostChannel(server, channelId);
      await sendAlertTest(channelId, await channelForTest(server, broadcasterId), text);
      return { channelName };
    },
  );
}
