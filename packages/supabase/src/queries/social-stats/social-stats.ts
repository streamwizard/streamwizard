import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "../../types/supabase";

type DBClient = SupabaseClient<Database>;
type Tables = Database["public"]["Tables"];

export type SocialPlatform = "youtube" | "instagram" | "tiktok";
export type SocialChannelDayInsert = Tables["social_channel_days"]["Insert"];
export type SocialChannelSnapshotInsert = Tables["social_channel_snapshots"]["Insert"];
export type SocialTrafficDayInsert = Tables["social_traffic_days"]["Insert"];
export type SocialPostInsert = Tables["social_posts"]["Insert"];
export type SocialPostSnapshotInsert = Tables["social_post_snapshots"]["Insert"];

/** PostgREST takes large upserts, but keep each request a sensible size. */
const UPSERT_BATCH = 500;

/** Runs `save` on slices of `rows`, so one call never sends thousands of rows. */
async function inBatches<T>(rows: T[], save: (batch: T[]) => PromiseLike<{ error: { message: string } | null }>, table: string): Promise<void> {
  for (let i = 0; i < rows.length; i += UPSERT_BATCH) {
    const { error } = await save(rows.slice(i, i + UPSERT_BATCH));
    if (error) throw new Error(`Couldn't save ${table}: ${error.message}`);
  }
}

/** The newest day with activity stored for a channel, or null before the first sync. */
export async function getLatestSocialChannelDay(
  client: DBClient,
  platform: SocialPlatform,
  channelId: string,
): Promise<string | null> {
  const { data, error } = await client
    .from("social_channel_days")
    .select("day")
    .eq("platform", platform)
    .eq("channel_id", channelId)
    .order("day", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (error) throw new Error(`Couldn't read social_channel_days: ${error.message}`);
  return data?.day ?? null;
}

/** Overwrites the given days: platforms revise recent days, so the newest numbers win. */
export function upsertSocialChannelDays(client: DBClient, rows: SocialChannelDayInsert[]): Promise<void> {
  return inBatches(rows, (b) => client.from("social_channel_days").upsert(b, { onConflict: "platform,channel_id,day" }), "social_channel_days");
}

export function upsertSocialChannelSnapshot(client: DBClient, row: SocialChannelSnapshotInsert): Promise<void> {
  return inBatches([row], (b) => client.from("social_channel_snapshots").upsert(b, { onConflict: "platform,channel_id,day" }), "social_channel_snapshots");
}

export function upsertSocialTrafficDays(client: DBClient, rows: SocialTrafficDayInsert[]): Promise<void> {
  return inBatches(rows, (b) => client.from("social_traffic_days").upsert(b, { onConflict: "platform,channel_id,day,source" }), "social_traffic_days");
}

/** Posts first, then their snapshots, which reference them. */
export async function upsertSocialPosts(
  client: DBClient,
  posts: SocialPostInsert[],
  snapshots: SocialPostSnapshotInsert[],
): Promise<void> {
  await inBatches(posts, (b) => client.from("social_posts").upsert(b, { onConflict: "platform,post_id" }), "social_posts");
  await inBatches(snapshots, (b) => client.from("social_post_snapshots").upsert(b, { onConflict: "platform,post_id,day" }), "social_post_snapshots");
}
