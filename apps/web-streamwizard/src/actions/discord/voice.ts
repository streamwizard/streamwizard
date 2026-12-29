"use server";

import { revalidatePath } from "next/cache";
import type { z } from "zod";
import { supabaseAdmin } from "@repo/supabase/next/admin";
import { clearProblems } from "@repo/supabase/queries/discord/servers/problems";
import { listStatChannels } from "@repo/supabase/queries/discord/servers/stat-channels";
import { createVoiceHub, deleteVoiceHub, getVoiceSettings, listVoiceHubs, updateVoiceHub, upsertVoiceSettings } from "@repo/supabase/queries/discord/voice";
import { ActionError } from "@/lib/action-error";
import { discordServerPath } from "@/lib/discord/pages";
import { voiceLobbyIdSchema, voiceLobbySchema, voiceStaffSchema } from "@/schemas/discord/voice";
import { type DiscordActionResult, discordServerAction } from "@/server/discord/servers/action";
import { discordBot } from "@/server/discord/servers/bot";
import { checkChannel, checkRole } from "@/server/discord/servers/checked-ids";
import { saveDiscordSettings } from "@/server/discord/servers/save-settings";

const LOBBY_GONE = "This lobby was deleted in the meantime. Reload the page to see what's left.";

/** Saves a lobby: the voice channel people join to get one of their own. The first lobby also switches voice on. */
export async function saveDiscordVoiceLobby(
  input: z.input<typeof voiceLobbySchema>,
): Promise<DiscordActionResult<{ botKnows: boolean; switchedOn: boolean }>> {
  return discordServerAction(
    input,
    { schema: voiceLobbySchema, tag: "discord.voice-lobby", failed: "Couldn't save the lobby. Try again in a minute." },
    async ({ server, settings }, { guildId, lobbyId, channelId, categoryId, nameTemplate, userLimit, remember }) => {
      const lobbies = await listVoiceHubs(supabaseAdmin, guildId);
      const current = lobbies.find(({ id }) => id === lobbyId);
      if (lobbyId && !current) throw new ActionError(LOBBY_GONE);
      if (lobbies.some(({ id, lobby_channel_id }) => id !== lobbyId && lobby_channel_id === channelId)) {
        throw new ActionError("That voice channel is already a lobby. Pick another one.");
      }
      const newPlace = channelId !== current?.lobby_channel_id || categoryId !== current.category_id;
      if (channelId !== current?.lobby_channel_id) {
        await checkChannel(server, channelId, ["voice"]);
        if ((await listStatChannels(supabaseAdmin, guildId)).some(({ channel_id }) => channel_id === channelId)) {
          throw new ActionError("That voice channel shows a number, so its name changes all the time. Pick another one.");
        }
      }
      if (categoryId !== null && categoryId !== current?.category_id) await checkChannel(server, categoryId, ["category"]);

      const wanted = {
        lobby_channel_id: channelId,
        category_id: categoryId,
        name_template: nameTemplate,
        default_user_limit: userLimit ?? 0,
        remember_owner_settings: remember,
      };
      const saved = current
        ? await updateVoiceHub(supabaseAdmin, guildId, current.id, wanted)
        : await createVoiceHub(supabaseAdmin, guildId, { ...wanted, staff_role_ids: null });
      if (!saved) throw new ActionError(LOBBY_GONE);
      // They were about the old channel or category. What is still wrong, the bot says again.
      if (current && newPlace) await clearProblems(supabaseAdmin, { guildId, feature: "voice", subjectId: current.id });

      const switchedOn = lobbies.length === 0 && !settings.voice_enabled;
      const botKnows = switchedOn
        ? (await saveDiscordSettings(settings, { voice_enabled: true })).botKnows
        : (await discordBot.refreshServer(guildId)).ok;
      revalidatePath(discordServerPath(guildId), "layout");
      return { botKnows, switchedOn };
    },
  );
}

/** Deletes a lobby. The voice channel stays in Discord, and so do the channels people have open until they leave. */
export async function deleteDiscordVoiceLobby(input: z.input<typeof voiceLobbyIdSchema>): Promise<DiscordActionResult<{ botKnows: boolean }>> {
  return discordServerAction(
    input,
    { schema: voiceLobbyIdSchema, tag: "discord.voice-lobby-delete", failed: "Couldn't delete the lobby. Try again in a minute." },
    async (_, { guildId, lobbyId }) => {
      await deleteVoiceHub(supabaseAdmin, guildId, lobbyId);
      await clearProblems(supabaseAdmin, { guildId, feature: "voice", subjectId: lobbyId });
      const { ok } = await discordBot.refreshServer(guildId);
      revalidatePath(discordServerPath(guildId), "layout");
      return { botKnows: ok };
    },
  );
}

/** Saves the roles that can manage every channel people make. */
export async function saveDiscordVoiceStaff(input: z.input<typeof voiceStaffSchema>): Promise<DiscordActionResult<{ botKnows: boolean }>> {
  return discordServerAction(
    input,
    { schema: voiceStaffSchema, tag: "discord.voice-staff", failed: "Couldn't save the roles. Try again in a minute." },
    async ({ server }, { guildId, staffRoleIds }) => {
      const wanted = [...new Set(staffRoleIds)];
      const saved = (await getVoiceSettings(supabaseAdmin, guildId))?.staff_role_ids ?? [];
      for (const roleId of wanted.filter((id) => !saved.includes(id))) await checkRole(server, roleId);
      await upsertVoiceSettings(supabaseAdmin, guildId, { staff_role_ids: wanted });
      const { ok } = await discordBot.refreshServer(guildId);
      revalidatePath(discordServerPath(guildId), "layout");
      return { botKnows: ok };
    },
  );
}
