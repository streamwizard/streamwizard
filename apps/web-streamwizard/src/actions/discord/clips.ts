"use server";

import { revalidatePath } from "next/cache";
import type { z } from "zod";
import { supabaseAdmin } from "@repo/supabase/next/admin";
import { createClipRule, deleteClipRule, getClipRule, listClipRules, updateClipRule } from "@repo/supabase/queries/discord/servers/clips";
import { clearProblems } from "@repo/supabase/queries/discord/servers/problems";
import { ActionError } from "@/lib/action-error";
import { discordServerPath } from "@/lib/discord/pages";
import { clipRuleIdSchema, clipRuleSchema, recapSchema } from "@/schemas/discord/clips";
import { checkOwnFolder } from "@/server/discord/clips/folders";
import { type DiscordActionResult, discordServerAction } from "@/server/discord/servers/action";
import { checkPostChannel } from "@/server/discord/servers/checked-ids";
import { saveDiscordSettings } from "@/server/discord/servers/save-settings";

const RULE_GONE = "This rule was deleted in the meantime. Reload the page to see what's left.";

/**
 * Saves which clips go to which channel. The first rule of a server also
 * switches clips on: there is nothing else to set.
 */
export async function saveDiscordClipRule(
  input: z.input<typeof clipRuleSchema>,
): Promise<DiscordActionResult<{ ruleId: string; switchedOn: boolean }>> {
  return discordServerAction(
    input,
    { schema: clipRuleSchema, tag: "discord.clip-rule", failed: "Couldn't save that. Try again in a minute." },
    async ({ server, settings }, { guildId, ruleId, channelId, scope, folderId, minViews, text, sendToFollowers }) => {
      const rules = await listClipRules(supabaseAdmin, guildId);
      const current = rules.find((rule) => rule.id === ruleId);
      if (ruleId && !current) throw new ActionError(RULE_GONE);

      // What was saved before was checked then. A channel that is gone since
      // shows as a problem, and doesn't stand in the way of a new text.
      const newChannel = channelId !== current?.channel_id;
      const newFolder = scope === "folder" && folderId !== current?.folder_id;
      // Without Embed Links a clip is a bare link instead of a player.
      if (newChannel) await checkPostChannel(server, channelId, ["EmbedLinks"]);
      if (newFolder) await checkOwnFolder(server.user_id, folderId);

      // Before the rule: if this fails, saving again starts from the same point.
      const switchedOn = rules.length === 0 && !settings.clips_enabled;
      if (switchedOn) await saveDiscordSettings(settings, { clips_enabled: true });

      const wanted = {
        channel_id: channelId,
        scope,
        folder_id: scope === "folder" ? folderId : null,
        min_views: minViews,
        text,
        send_to_followers: sendToFollowers,
      };
      const saved = current
        ? await updateClipRule(supabaseAdmin, guildId, current.id, wanted)
        : await createClipRule(supabaseAdmin, guildId, wanted);
      if (!saved) throw new ActionError(RULE_GONE);

      // They were about the old channel or folder. What is still wrong comes back within a minute.
      if (current && (newChannel || newFolder || scope !== current.scope)) {
        await clearProblems(supabaseAdmin, { guildId, feature: "clips", subjectId: saved.id });
      }
      revalidatePath(discordServerPath(guildId), "layout");
      return { ruleId: saved.id, switchedOn };
    },
  );
}

/** Deletes a rule. Without any rule left there is nothing to post, so the switch goes off with the last one. */
export async function deleteDiscordClipRule(input: z.input<typeof clipRuleIdSchema>): Promise<DiscordActionResult> {
  return discordServerAction(
    input,
    { schema: clipRuleIdSchema, tag: "discord.clip-rule-delete", failed: "Couldn't delete that rule. Try again in a minute." },
    async ({ settings }, { guildId, ruleId }) => {
      if (await getClipRule(supabaseAdmin, guildId, ruleId)) await deleteClipRule(supabaseAdmin, guildId, ruleId);
      const left = await listClipRules(supabaseAdmin, guildId);
      if (left.length === 0 && settings.clips_enabled) await saveDiscordSettings(settings, { clips_enabled: false });
      revalidatePath(discordServerPath(guildId), "layout");
      return {};
    },
  );
}

/** Saves where the recap goes and what stands above it. The first time also switches it on. */
export async function saveDiscordRecap(input: z.input<typeof recapSchema>): Promise<DiscordActionResult<{ switchedOn: boolean }>> {
  return discordServerAction(
    input,
    { schema: recapSchema, tag: "discord.recap", failed: "Couldn't save the recap. Try again in a minute." },
    async ({ server, settings }, { guildId, channelId, text }) => {
      const newChannel = channelId !== settings.recap_channel_id;
      if (newChannel) await checkPostChannel(server, channelId);

      const switchedOn = settings.recap_channel_id === null && !settings.recap_enabled;
      await saveDiscordSettings(settings, { recap_channel_id: channelId, recap_text: text, ...(switchedOn ? { recap_enabled: true } : {}) });
      // They were about the old channel.
      if (newChannel) await clearProblems(supabaseAdmin, { guildId, feature: "recap" });
      revalidatePath(discordServerPath(guildId), "layout");
      return { switchedOn };
    },
  );
}
