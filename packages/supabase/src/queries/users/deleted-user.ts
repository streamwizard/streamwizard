import type { PlatformEventType } from "@repo/schemas/platform-events";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "../../types/supabase";

const USER_DELETED: PlatformEventType = "user.deleted";

/**
 * The user a Twitch account belonged to, read from the user.deleted event that
 * delete_user_data writes in the same transaction. Finds them after their
 * integration row is gone, for as long as the event is kept (30 days). Null
 * when no such deletion is known. Throws on a failed read.
 */
export async function getDeletedUserIdByTwitchUserId(
  client: SupabaseClient<Database>,
  twitchUserId: string,
): Promise<string | null> {
  const { data, error } = await client
    .from("platform_events")
    .select("subject_user_id")
    .eq("event_type", USER_DELETED)
    .eq("payload->>twitch_user_id", twitchUserId)
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (error) throw error;
  return data?.subject_user_id ?? null;
}
