import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "../../../types/supabase";
import { failPost, retryPostLater, SENT_FROM_STATES } from "../../../lib/discord-posts";

type DBClient = SupabaseClient<Database>;

export type DiscordRecapPost = Database["public"]["Tables"]["discord_recap_posts"]["Row"];
type RecapKey = Pick<DiscordRecapPost, "guild_id" | "stream_id">;
const keyOf = ({ guild_id, stream_id }: RecapKey) => ({ guild_id, stream_id });

// The recap after a stream, one per server. It waits until due_at, so a part
// that starts right after a dropped connection joins it: stream_id is the first
// part, stream_ids holds all of them. Then it is 'sending', and 'posted' or
// 'failed'.

/** Two parts of one stream can start at the same moment. More often in a row than this is a fault. */
const MAX_TRIES = 3;

async function getWaitingRecap(client: DBClient, guildId: string, startedAt: Date): Promise<DiscordRecapPost | null> {
  const { data, error } = await client
    .from("discord_recap_posts")
    .select("*")
    .eq("guild_id", guildId)
    .eq("state", "waiting")
    .gte("due_at", startedAt.toISOString())
    .order("due_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (error) throw error;
  return data;
}

/**
 * A stream starts. When the recap of the part before it still waits, this
 * stream joins it and the recap is held until `holdUntil`: later than a stream
 * can last, because queueRecap() sets the real time when this part ends.
 * False: nothing waits, so this stream gets a recap of its own.
 */
export async function joinWaitingRecap(
  client: DBClient,
  { guildId, streamId, startedAt, holdUntil }: { guildId: string; streamId: string; startedAt: Date; holdUntil: Date },
): Promise<boolean> {
  for (let attempt = 0; attempt < MAX_TRIES; attempt++) {
    const recap = await getWaitingRecap(client, guildId, startedAt);
    if (!recap) return false;
    if (recap.stream_ids.includes(streamId)) return true;

    // Only the row we just read: a recap that went out meanwhile, or that got
    // another part, isn't overwritten.
    const { data, error } = await client
      .from("discord_recap_posts")
      .update({ stream_ids: [...recap.stream_ids, streamId], due_at: holdUntil.toISOString() })
      .match(keyOf(recap))
      .eq("state", "waiting")
      .eq("due_at", recap.due_at)
      .select("stream_id");
    if (error) throw error;
    if (data.length > 0) return true;
  }
  throw new Error("The waiting recap kept changing");
}

/**
 * A stream ended: its recap goes out at `dueAt`. A part that joined an earlier
 * recap moves that one. Ending the same stream twice makes no second recap.
 */
export async function queueRecap(
  client: DBClient,
  { guildId, streamId, dueAt }: { guildId: string; streamId: string; dueAt: Date },
): Promise<void> {
  const { data, error } = await client
    .from("discord_recap_posts")
    .select("guild_id, stream_id")
    .eq("guild_id", guildId)
    .contains("stream_ids", [streamId])
    .limit(1)
    .maybeSingle();
  if (error) throw error;

  const { error: writeError } = data
    ? await client
        .from("discord_recap_posts")
        .update({ due_at: dueAt.toISOString() })
        .match(keyOf(data))
        .eq("state", "waiting")
    : await client
        .from("discord_recap_posts")
        .upsert(
          { guild_id: guildId, stream_id: streamId, stream_ids: [streamId], due_at: dueAt.toISOString() },
          { onConflict: "guild_id,stream_id", ignoreDuplicates: true },
        );
  if (writeError) throw writeError;
}

/** Recaps to send, for the first time or again ('sending'), and the ones given up just now ('failed'). See claim_discord_recap_posts(). */
export async function claimRecapPosts(client: DBClient, limit = 20): Promise<DiscordRecapPost[]> {
  const { data, error } = await client.rpc("claim_discord_recap_posts", { p_limit: limit });
  if (error) throw error;
  return data;
}

export async function markRecapPosted(
  client: DBClient,
  post: RecapKey,
  { channelId, messageId }: { channelId: string; messageId: string },
): Promise<void> {
  const { error } = await client
    .from("discord_recap_posts")
    .update({ state: "posted", channel_id: channelId, message_id: messageId, claimed_at: null })
    .match(keyOf(post))
    .in("state", SENT_FROM_STATES);
  if (error) throw error;
}

export const retryRecapLater = (client: DBClient, post: RecapKey, at: Date): Promise<void> =>
  retryPostLater(client, "discord_recap_posts", keyOf(post), at);

export const failRecap = (client: DBClient, post: RecapKey): Promise<void> => failPost(client, "discord_recap_posts", keyOf(post));
