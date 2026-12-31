import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "../../types/supabase";
import { fetchAllPages } from "../../lib/fetch-all-pages";
import { readByIds } from "../../lib/read-by-ids";

// Go-live posts in the StreamWizard Discord (SW-336). rest-api writes one
// row per message it posts; the newest row per broadcaster is what the
// cooldown and the stream.offline edit key on. web-admin reads for the
// dashboard. Service-role only.

type DBClient = SupabaseClient<Database>;
export type DiscordLivePost = Database["public"]["Tables"]["discord_live_posts"]["Row"];
export type DiscordLivePostInsert = Database["public"]["Tables"]["discord_live_posts"]["Insert"];

/** Newest post for a broadcaster, ended or not. */
export async function getLatestLivePost(client: DBClient, broadcasterId: string): Promise<DiscordLivePost | null> {
  const { data, error } = await client
    .from("discord_live_posts")
    .select("*")
    .eq("broadcaster_id", broadcasterId)
    .order("posted_at", { ascending: false })
    .limit(1)
    .maybeSingle();

  if (error) throw error;
  return data;
}

/**
 * Posts sent between these two moments that still say live while their stream
 * is over, also when the channel is live again with another stream. `endedAt`
 * is null when that stream's end isn't known any more.
 */
export async function listLivePostsLeftOpen(
  client: DBClient,
  posted: { after: Date; before: Date },
): Promise<{ post: DiscordLivePost; endedAt: string | null }[]> {
  const posts = await fetchAllPages((from, to) =>
    client
      .from("discord_live_posts")
      .select("*")
      .is("ended_at", null)
      .gte("posted_at", posted.after.toISOString())
      .lt("posted_at", posted.before.toISOString())
      .order("posted_at")
      .order("id")
      .range(from, to),
  );
  const channels = await readByIds(
    posts.map((post) => post.broadcaster_id),
    (ids) => client.from("broadcaster_live_status").select("broadcaster_id, stream_id, is_live, stream_ended_at").in("broadcaster_id", ids),
  );

  const lastStreams = new Map(channels.map((channel) => [channel.broadcaster_id, channel]));
  return posts.flatMap((post) => {
    const last = lastStreams.get(post.broadcaster_id);
    if (last?.stream_id !== post.stream_id) return [{ post, endedAt: null }];
    return last.is_live ? [] : [{ post, endedAt: last.stream_ended_at }];
  });
}

export async function insertLivePost(client: DBClient, row: DiscordLivePostInsert): Promise<DiscordLivePost> {
  const { data, error } = await client.from("discord_live_posts").insert(row).select("*").single();

  if (error) throw error;
  return data;
}

export async function markLivePostEnded(client: DBClient, id: string, endedAt: string): Promise<void> {
  const { error } = await client.from("discord_live_posts").update({ ended_at: endedAt }).eq("id", id);

  if (error) throw error;
}

/**
 * A stream that dropped and came back within the cooldown reuses its message
 * instead of posting again. The row follows the new stream: fresh stream id,
 * start time and title, and it is open again.
 */
export async function reviveLivePost(
  client: DBClient,
  id: string,
  patch: Pick<DiscordLivePostInsert, "stream_id" | "started_at" | "title" | "game_name">,
): Promise<void> {
  const { error } = await client
    .from("discord_live_posts")
    .update({ ...patch, ended_at: null })
    .eq("id", id);

  if (error) throw error;
}

/** channel.update changed the title or category while the post is open. */
export async function updateLivePostDetails(
  client: DBClient,
  id: string,
  patch: Pick<DiscordLivePostInsert, "title" | "game_name">,
): Promise<void> {
  const { error } = await client.from("discord_live_posts").update(patch).eq("id", id);

  if (error) throw error;
}

export interface DiscordLiveOptIn {
  userId: string;
  name: string | null;
  avatarUrl: string | null;
  discordUserId: string;
  discordUsername: string | null;
  twitchUsername: string | null;
  /** Go-live posts, the user's switch. */
  livePosts: boolean;
  /** The live role, the user's switch. */
  liveRole: boolean;
  lastPostedAt: string | null;
}

/**
 * Everyone with Discord linked, with both of their switches. Defaults are
 * on, so the list starts from integrations_discord and only reads
 * user_preferences for the explicit offs. No PostgREST embeds here:
 * user_preferences points at auth.users, not public.users.
 */
export async function listDiscordLiveOptIns(client: DBClient): Promise<DiscordLiveOptIn[]> {
  const rows = await fetchAllPages((from, to) =>
    client.from("integrations_discord").select("user_id, discord_user_id, discord_username").order("user_id").range(from, to),
  );

  const ids = rows.map((row) => row.user_id);
  const [users, twitch, prefs] = await Promise.all([
    // Each user with only their newest post: all posts of a hundred streamers can be more than one answer holds.
    readByIds(ids, (some) =>
      client
        .from("users")
        .select("id, name, avatar_url, discord_live_posts(posted_at)")
        .in("id", some)
        .order("posted_at", { referencedTable: "discord_live_posts", ascending: false })
        .limit(1, { referencedTable: "discord_live_posts" }),
    ),
    readByIds(ids, (some) => client.from("integrations_twitch").select("user_id, twitch_username").in("user_id", some)),
    readByIds(ids, (some) =>
      client.from("user_preferences").select("user_id, discord_live_notifications, discord_live_role").in("user_id", some),
    ),
  ]);

  const userById = new Map(users.map((row) => [row.id, row]));
  const twitchByUser = new Map(twitch.map((row) => [row.user_id, row.twitch_username]));
  const prefsByUser = new Map(prefs.map((row) => [row.user_id, row]));

  return rows
    .map((row) => ({
      userId: row.user_id,
      name: userById.get(row.user_id)?.name ?? null,
      avatarUrl: userById.get(row.user_id)?.avatar_url ?? null,
      discordUserId: row.discord_user_id,
      discordUsername: row.discord_username,
      twitchUsername: twitchByUser.get(row.user_id) ?? null,
      livePosts: prefsByUser.get(row.user_id)?.discord_live_notifications ?? true,
      liveRole: prefsByUser.get(row.user_id)?.discord_live_role ?? true,
      lastPostedAt: userById.get(row.user_id)?.discord_live_posts[0]?.posted_at ?? null,
    }))
    .sort((a, b) => (a.name ?? a.twitchUsername ?? "").localeCompare(b.name ?? b.twitchUsername ?? ""));
}
