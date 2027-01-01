import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "../../types/supabase";

type DBClient = SupabaseClient<Database>;

// Clips that were deleted on Twitch. Such a clip keeps its row and its folders,
// with `gone_from_twitch` set; every query that offers clips leaves it out. An
// upsert with what Twitch gives (upsertClips) takes the mark away again.

/** Twitch clip ids travel in the request URL, so fewer fit than of other ids. */
const CLIP_IDS_PER_REQUEST = 50;

/**
 * The Twitch ids of an account's clips that Twitch didn't give since `before`,
 * the longest unchecked first, hidden ones included. Never more than 1000
 * (PostgREST's limit), so ask for fewer.
 */
export async function listClipsToLookUp(
  client: DBClient,
  userId: string,
  { before, madeBefore, limit }: { before: Date; madeBefore: Date; limit: number },
): Promise<string[]> {
  const { data, error } = await client
    .from("clips")
    .select("twitch_clip_id")
    .eq("user_id", userId)
    .lt("twitch_checked_at", before.toISOString())
    .lt("created_at_twitch", madeBefore.toISOString())
    .order("twitch_checked_at", { ascending: true })
    .order("id")
    .limit(limit);
  if (error) throw error;
  return data.map((clip) => clip.twitch_clip_id);
}

/**
 * Hides clips that Twitch no longer had when it was asked at `askedAt`. One
 * that Twitch gave to another sync since then stays visible.
 */
export async function hideGoneClips(client: DBClient, userId: string, twitchClipIds: string[], askedAt: Date): Promise<void> {
  for (let i = 0; i < twitchClipIds.length; i += CLIP_IDS_PER_REQUEST) {
    const { error } = await client
      .from("clips")
      .update({ gone_from_twitch: true, twitch_checked_at: askedAt.toISOString() })
      .eq("user_id", userId)
      .in("twitch_clip_id", twitchClipIds.slice(i, i + CLIP_IDS_PER_REQUEST))
      .lt("twitch_checked_at", askedAt.toISOString());
    if (error) throw error;
  }
}
