import { supabase } from "@repo/supabase";
import { deleteMemberActivity, optInToActivity } from "@repo/supabase/queries/discord/activity";
import { activity } from "@/modules/analytics/counter";
import { dropMemberSession, invalidateSettingsCache } from "./activity-tracker";

/**
 * Erases what the bot counted about a member in one guild: daily messages,
 * reactions and voice time, voice sessions and their join-number row. With
 * `optOut` (from /privacy delete) the member is also opted out, so nothing new
 * is counted until they run /privacy resume. Leaving the server erases without
 * opting out. Throws on a DB error so the caller can tell the member.
 */
export async function eraseMemberActivity(guildId: string, userId: string, options: { optOut: boolean }): Promise<void> {
  // Drop the open voice session first, so closing it later can't write new rows.
  dropMemberSession(guildId, userId);
  activity.forgetPerson(guildId, userId);
  await deleteMemberActivity(supabase, guildId, userId, options);
  invalidateSettingsCache(guildId);
}

/** Opts a member back in to activity tracking in one guild. */
export async function resumeMemberActivity(guildId: string, userId: string): Promise<void> {
  await optInToActivity(supabase, guildId, userId);
  invalidateSettingsCache(guildId);
}
