"use server";

import { revalidatePath } from "next/cache";
import type { z } from "zod";
import { DiscordApi, DiscordApiError } from "@repo/discord-api";
import { validateBirthday } from "@repo/discord-message/birthday";
import { supabaseAdmin } from "@repo/supabase/next/admin";
import { clearProblems } from "@repo/supabase/queries/discord/servers/problems";
import { listRoleRules } from "@repo/supabase/queries/discord/servers/role-rules";
import type { DiscordServerSettings } from "@repo/supabase/queries/discord/servers/settings";
import { ActionError } from "@/lib/action-error";
import { discordServerPath } from "@/lib/discord/pages";
import { env } from "@/lib/env";
import { discordServerSchema } from "@/schemas/discord";
import { discordBirthdaysSchema } from "@/schemas/discord/birthdays";
import { checkPlaceFor } from "@/server/discord/messages/checks";
import { hasOnlyOwnPictures, NOT_THEIR_PICTURE } from "@/server/discord/messages/pictures";
import { type DiscordActionResult, discordServerAction } from "@/server/discord/servers/action";
import { discordBot } from "@/server/discord/servers/bot";
import { checkRoleToGive } from "@/server/discord/servers/checked-ids";
import type { ActiveServer } from "@/server/discord/servers/page";
import { saveDiscordSettings } from "@/server/discord/servers/save-settings";
import { countSend } from "@/server/discord/servers/send-limit";
import { forgetServerLists } from "@/server/workflows/discord-lists";

/** It comes off after a day, so nobody may need it for something else. */
async function checkBirthdayRole(server: ActiveServer["server"], settings: DiscordServerSettings, roleId: string): Promise<void> {
  await checkRoleToGive(server, roleId);
  const rules = await listRoleRules(supabaseAdmin, server.guild_id);
  if ([settings.live_role_id, settings.join_role_id, ...rules.map((rule) => rule.role_id)].includes(roleId)) {
    throw new ActionError("The bot already gives this role for something else, and a birthday role comes off after a day. Pick another one.");
  }
}

/**
 * Saves everything about birthdays. Only a channel or role that changed is
 * looked up at Discord. The first channel also switches it on.
 */
export async function saveDiscordBirthdays(input: z.input<typeof discordBirthdaysSchema>): Promise<DiscordActionResult<{ botKnows: boolean; switchedOn: boolean }>> {
  return discordServerAction(
    input,
    { schema: discordBirthdaysSchema, tag: "discord.birthdays", failed: "Couldn't save your birthdays. Try again in a minute." },
    async ({ server, settings }, { guildId, channelId, message, roleId, ...rest }) => {
      const [issue] = validateBirthday(message, server.name);
      if (issue) throw new ActionError(issue.message);
      if (!hasOnlyOwnPictures(message, server)) throw new ActionError(NOT_THEIR_PICTURE);
      if (settings.birthdays_enabled && !channelId) throw new ActionError("Pick a channel, or switch birthdays off first.");
      if (channelId && channelId !== settings.birthday_channel_id) await checkPlaceFor(server, channelId, message);
      const newRole = roleId !== settings.birthday_role_id;
      if (roleId && newRole) await checkBirthdayRole(server, settings, roleId);

      // They can be about the old role. What is wrong with the channel, the bot says again as soon as it hears about the save.
      if (newRole) await clearProblems(supabaseAdmin, { guildId, feature: "birthdays" });
      const switchedOn = channelId !== null && settings.birthday_channel_id === null && !settings.birthdays_enabled;
      const { botKnows } = await saveDiscordSettings(settings, {
        birthday_channel_id: channelId,
        birthday_message: message,
        birthday_hour: rest.hour,
        birthday_time_zone: rest.timeZone,
        birthday_ping: rest.ping,
        birthday_role_id: roleId,
        birthday_list: rest.list,
        birthday_server_years: rest.serverYears,
        ...(switchedOn ? { birthdays_enabled: true } : {}),
      });
      revalidatePath(discordServerPath(guildId), "layout");
      return { botKnows, switchedOn };
    },
  );
}

/** Has the bot post the saved message, as if it is the birthday of whoever added the bot. It pings nobody and gives no role. */
export async function testDiscordBirthday(input: z.input<typeof discordServerSchema>): Promise<DiscordActionResult> {
  return discordServerAction(
    input,
    { schema: discordServerSchema.strict(), tag: "discord.birthday-test", failed: "Couldn't send the test. Try again in a minute." },
    async ({ settings }, { guildId }) => {
      if (!settings.birthday_channel_id) throw new ActionError("Pick a channel and save first. Then you can send a test.");
      countSend(guildId);
      const answer = await discordBot.testBirthday(guildId);
      if (!answer.ok) throw new ActionError(answer.error);
      return {};
    },
  );
}

/** Makes the role for birthdays in the server. It stands apart in the member list and may do nothing. */
export async function makeBirthdayRole(input: z.input<typeof discordServerSchema>): Promise<DiscordActionResult<{ id: string; name: string }>> {
  return discordServerAction(
    input,
    { schema: discordServerSchema.strict(), tag: "discord.birthday-role", failed: "Couldn't make the role. Look in Discord to see if it's there before you try again." },
    async (_active, { guildId }) => {
      countSend(guildId);
      try {
        const { id, name } = await new DiscordApi({ guildId, botToken: env.DISCORD_BOT_TOKEN }).guilds.createRole({
          name: "Birthday",
          color: 0xf47fff,
          hoist: true,
          mentionable: false,
          reason: "Made in the StreamWizard dashboard",
        });
        // Or the page would say that the new one was deleted.
        forgetServerLists();
        revalidatePath(discordServerPath(guildId), "layout");
        return { id, name };
      } catch (error) {
        if (!(error instanceof DiscordApiError)) throw error;
        if (error.kind === "not_allowed") throw new ActionError("The bot may not make roles in your server. Give its role Manage Roles in Discord, or pick a role that is already there.");
        throw new ActionError("Discord didn't confirm the new role. Look in your server: if there is one named Birthday, pick it here. If not, try again in a minute.");
      }
    },
  );
}
