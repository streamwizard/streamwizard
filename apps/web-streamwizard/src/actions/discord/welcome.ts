"use server";

import { revalidatePath } from "next/cache";
import type { z } from "zod";
import { validateWelcome } from "@repo/discord-message/welcome";
import { supabaseAdmin } from "@repo/supabase/next/admin";
import { listRoleRules } from "@repo/supabase/queries/discord/servers/role-rules";
import { ActionError } from "@/lib/action-error";
import { discordServerPath } from "@/lib/discord/tabs";
import { ROLE_FROM_TWITCH } from "@/lib/discord/welcome/join-role";
import { discordServerSchema } from "@/schemas/discord";
import { discordWelcomeSchema } from "@/schemas/discord/welcome";
import { countAlertTest } from "@/server/discord/alerts/send-test";
import { type DiscordActionResult, discordServerAction } from "@/server/discord/servers/action";
import { discordBot } from "@/server/discord/servers/bot";
import { checkPostChannel, checkRoleToGive } from "@/server/discord/servers/checked-ids";
import { saveDiscordSettings } from "@/server/discord/servers/save-settings";

/**
 * Saves the welcome message, its channel and the role for new members. Only a
 * channel or role that changed is looked up at Discord: one that was deleted
 * since shows on the page by itself, and doesn't keep the text from being saved.
 */
export async function saveDiscordWelcome(input: z.input<typeof discordWelcomeSchema>): Promise<DiscordActionResult<{ botKnows: boolean }>> {
  return discordServerAction(
    input,
    { schema: discordWelcomeSchema, tag: "discord.welcome", failed: "Couldn't save your welcome message. Try again in a minute." },
    async ({ server, settings }, { guildId, channelId, message, roleId }) => {
      const [issue] = validateWelcome(message, server.name);
      if (issue) throw new ActionError(issue.message);
      if (settings.welcome_enabled && !channelId) throw new ActionError("Pick a channel, or switch the welcome message off first.");
      if (settings.join_role_enabled && !roleId) throw new ActionError("Pick a role, or switch the role for new members off first.");

      if (channelId && channelId !== settings.welcome_channel_id) {
        await checkPostChannel(server, channelId, message.elements.some(({ type }) => type === "embed") ? ["EmbedLinks"] : []);
      }
      if (roleId && roleId !== settings.join_role_id) {
        await checkRoleToGive(server, roleId);
        const rules = await listRoleRules(supabaseAdmin, guildId);
        if (roleId === settings.live_role_id || rules.some((rule) => rule.role_id === roleId)) throw new ActionError(ROLE_FROM_TWITCH);
      }

      const { botKnows } = await saveDiscordSettings(settings, {
        welcome_channel_id: channelId,
        welcome_message: message,
        join_role_id: roleId,
      });
      revalidatePath(discordServerPath(guildId), "layout");
      return { botKnows };
    },
  );
}

/** Has the bot post the saved welcome message, as if the person who added the bot just joined. It pings nobody. */
export async function testDiscordWelcome(input: z.input<typeof discordServerSchema>): Promise<DiscordActionResult> {
  return discordServerAction(
    input,
    { schema: discordServerSchema.strict(), tag: "discord.welcome-test", failed: "Couldn't send the test. Try again in a minute." },
    async ({ settings }, { guildId }) => {
      if (!settings.welcome_channel_id || !settings.welcome_message) throw new ActionError("Pick a channel and save first. Then you can send a test.");
      countAlertTest(guildId);
      const answer = await discordBot.testWelcome(guildId);
      if (!answer.ok) throw new ActionError(answer.error);
      return {};
    },
  );
}
