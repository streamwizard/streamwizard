import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "../../../types/supabase";
import { readByIds } from "../../../lib/read-by-ids";
import type { DayRange } from "./analytics";

type DBClient = SupabaseClient<Database>;
type Functions = Database["public"]["Functions"];

// How much each member of a streamer's server writes, reacts and talks per day,
// where the streamer counts that. Only what add_discord_activity() saved: never
// a channel, an hour or a text. It is kept 90 days, and goes when somebody
// leaves or says no (deleteMemberActivity() in ../activity.ts).

/** What one member did in a range. `active_days`: on how many days they did something. */
export type MemberNumbers = Functions["discord_analytics_top_members"]["Returns"][number];
export type MemberGroup = Functions["discord_analytics_member_groups"]["Returns"][number];
export type MemberRank = Functions["discord_analytics_member_rank"]["Returns"][number];

/** The first `limit` of each list: messages, reactions, time in voice and days. Somebody can be in more than one. */
export async function listTopMembers(client: DBClient, guildId: string, { from, to }: DayRange, limit: number): Promise<MemberNumbers[]> {
  const { data, error } = await client.rpc("discord_analytics_top_members", { p_guild_id: guildId, p_from: from, p_to: to, p_limit: limit });
  if (error) throw error;
  return data;
}

/** How many members did something on one day of the range, on two, and so on. */
export async function getMemberGroups(client: DBClient, guildId: string, { from, to }: DayRange): Promise<MemberGroup[]> {
  const { data, error } = await client.rpc("discord_analytics_member_groups", { p_guild_id: guildId, p_from: from, p_to: to });
  if (error) throw error;
  return data;
}

/** What one member has and their place in the server, or null when nothing was counted for them. */
export async function getMemberRank(client: DBClient, guildId: string, userId: string, { from, to }: DayRange): Promise<MemberRank | null> {
  const { data, error } = await client.rpc("discord_analytics_member_rank", { p_guild_id: guildId, p_user_id: userId, p_from: from, p_to: to });
  if (error) throw error;
  return data[0] ?? null;
}

/** Somebody left the server: their numbers go. The totals of the server stay. */
export async function forgetMemberNumbers(client: DBClient, guildId: string, userIds: readonly string[]): Promise<void> {
  await readByIds(userIds, (ids) => client.from("discord_daily_activity").delete().eq("guild_id", guildId).in("user_id", ids));
}

/** The same for whoever left while the bot was away: everybody who isn't in `memberIds`. */
export async function forgetDepartedMembers(client: DBClient, guildId: string, memberIds: readonly string[]): Promise<void> {
  const { error } = await client.rpc("forget_departed_discord_members", { p_guild_id: guildId, p_member_ids: [...memberIds] });
  if (error) throw error;
}
