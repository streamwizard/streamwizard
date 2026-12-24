import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "../types/supabase";

type DBClient = SupabaseClient<Database>;
type PostTable = "discord_alert_posts" | "discord_clip_posts" | "discord_recap_posts";
/** The primary key of a post, by column. */
type PostKey = Record<string, string>;

// What alert, clip and recap posts do the same way. Each one has its row before
// it is sent; the claim_discord_*_posts() functions hand out the ones to try again.

/** Gives a claimed post back: the claim function hands it out again from `at`. */
export async function retryPostLater(client: DBClient, table: PostTable, key: PostKey, at: Date): Promise<void> {
  const { error } = await client.from(table).update({ next_attempt_at: at.toISOString(), claimed_at: null }).match(key);
  if (error) throw error;
}

/** Gives a post up. One that did reach Discord stays as it is. */
export async function failPost(client: DBClient, table: PostTable, key: PostKey): Promise<void> {
  const { error } = await client.from(table).update({ state: "failed", claimed_at: null }).match(key).eq("state", "sending");
  if (error) throw error;
}

/**
 * The states a post can be in when its message turns out to be in Discord. Also
 * 'failed': another process can give a post up while this one is still sending it.
 */
export const SENT_FROM_STATES = ["sending", "failed"];

const UNIQUE_VIOLATION = "23505";

/** Whether an insert or update failed because that row is there already. */
export function isDuplicateRow(error: { code: string }): boolean {
  return error.code === UNIQUE_VIOLATION;
}
