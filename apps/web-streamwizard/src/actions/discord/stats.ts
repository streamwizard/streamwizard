"use server";

import { revalidatePath } from "next/cache";
import type { z } from "zod";
import { supabaseAdmin } from "@repo/supabase/next/admin";
import { clearProblems } from "@repo/supabase/queries/discord/servers/problems";
import { createStatChannel, deleteStatChannel, listStatChannels, updateStatChannel } from "@repo/supabase/queries/discord/servers/stat-channels";
import { listVoiceHubs } from "@repo/supabase/queries/discord/voice";
import { ActionError } from "@/lib/action-error";
import { discordServerPath } from "@/lib/discord/pages";
import { toTemplate } from "@/lib/discord/voice/stat-text";
import { newStatChannelSchema, statChannelIdSchema, statChannelSchema } from "@/schemas/discord/stats";
import { type DiscordActionResult, discordServerAction } from "@/server/discord/servers/action";
import { saveDiscordSettings } from "@/server/discord/servers/save-settings";
import { checkStatChannel } from "@/server/discord/voice/stat-channel";

/** Lets a voice channel show a number. The first one also switches the feature on. */
export async function addDiscordStatChannel(input: z.input<typeof newStatChannelSchema>): Promise<DiscordActionResult<{ switchedOn: boolean }>> {
  return discordServerAction(
    input,
    { schema: newStatChannelSchema, tag: "discord.stat-channel-add", failed: "Couldn't save that channel. Try again in a minute." },
    async ({ server, settings }, { guildId, channelId, kind, ...text }) => {
      await checkStatChannel(server, channelId);
      if ((await listVoiceHubs(supabaseAdmin, guildId)).some(({ lobby_channel_id }) => lobby_channel_id === channelId)) {
        throw new ActionError("That channel is a lobby, and people find it by its name. Pick another one.");
      }
      const isFirst = (await listStatChannels(supabaseAdmin, guildId)).length === 0;
      if (!(await createStatChannel(supabaseAdmin, guildId, { channel_id: channelId, kind, template: toTemplate(text) }))) {
        throw new ActionError("That channel already shows a number. Pick another one.");
      }
      const switchedOn = isFirst && !settings.stats_enabled;
      if (switchedOn) await saveDiscordSettings(settings, { stats_enabled: true });
      revalidatePath(discordServerPath(guildId), "layout");
      return { switchedOn };
    },
  );
}

/** Changes which number a channel shows, or the text around it. */
export async function saveDiscordStatChannel(input: z.input<typeof statChannelSchema>): Promise<DiscordActionResult> {
  return discordServerAction(
    input,
    { schema: statChannelSchema, tag: "discord.stat-channel", failed: "Couldn't save that. Try again in a minute." },
    async (_, { guildId, statId, kind, ...text }) => {
      if (!(await updateStatChannel(supabaseAdmin, guildId, statId, { kind, template: toTemplate(text) }))) {
        throw new ActionError("This one was deleted in the meantime. Reload the page to see what's left.");
      }
      // It was about the old text. What is still wrong shows again with the next try.
      await clearProblems(supabaseAdmin, { guildId, feature: "stats", subjectId: statId });
      revalidatePath(discordServerPath(guildId), "layout");
      return {};
    },
  );
}

/** Stops showing a number in a channel. The channel stays, with the last name it got. */
export async function deleteDiscordStatChannel(input: z.input<typeof statChannelIdSchema>): Promise<DiscordActionResult> {
  return discordServerAction(
    input,
    { schema: statChannelIdSchema, tag: "discord.stat-channel-delete", failed: "Couldn't delete that. Try again in a minute." },
    async (_, { guildId, statId }) => {
      await deleteStatChannel(supabaseAdmin, guildId, statId);
      revalidatePath(discordServerPath(guildId), "layout");
      return {};
    },
  );
}
