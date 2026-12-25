import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "../../../types/supabase";
import { failPost, giveBackPost, SENT_FROM_STATES } from "../../../lib/discord-posts";

type DBClient = SupabaseClient<Database>;

export type DiscordRecapPost = Database["public"]["Tables"]["discord_recap_posts"]["Row"];
type RecapKey = Pick<DiscordRecapPost, "guild_id" | "stream_id">;
const keyOf = ({ guild_id, stream_id }: RecapKey) => ({ guild_id, stream_id });

// The recap after a stream, one per server. Its row is there from the start of
// the stream and holds every part of it (stream_ids). It is 'waiting' until
// due_at, then 'sending', and 'posted' or 'failed'.

/**
 * A stream is on, or was: it joins the recap of the part before it, or gets one
 * of its own. The database works out when that is due, from what is on now, so
 * it doesn't matter how late, how often or in which order this is called. See
 * save_discord_recap_part(). claimRecapPosts() finds what nobody saved.
 */
export async function saveRecapPart(client: DBClient, { guildId, streamId }: { guildId: string; streamId: string }): Promise<void> {
  const { error } = await client.rpc("save_discord_recap_part", { p_guild_id: guildId, p_stream_id: streamId });
  if (error) throw error;
}

/** Recaps to send, for the first time or again. See claim_discord_recap_posts(). */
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

/** Tries a recap again from `at`. It may be in `channelId` by now, also when the server picks another channel. */
export async function retryRecapLater(client: DBClient, post: RecapKey, at: Date, channelId: string): Promise<void> {
  const { error } = await client
    .from("discord_recap_posts")
    .update({ channel_id: channelId, next_attempt_at: at.toISOString(), claimed_at: null })
    .match(keyOf(post))
    .eq("state", "sending");
  if (error) throw error;
}

/** Sends a recap from `at`, as if for the first time: it certainly isn't in Discord. */
export const giveBackRecap = (client: DBClient, post: RecapKey & Pick<DiscordRecapPost, "attempts">, at: Date): Promise<void> =>
  giveBackPost(client, "discord_recap_posts", keyOf(post), { attempts: post.attempts }, at);

export const failRecap = (client: DBClient, post: RecapKey): Promise<void> => failPost(client, "discord_recap_posts", keyOf(post));
