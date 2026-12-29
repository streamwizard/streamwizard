import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "../../../types/supabase";
import { failPost, giveBackPost, isDuplicateRow, retryPostLater, SENT_FROM_STATES } from "../../../lib/discord-posts";
import { fetchAllPages } from "../../../lib/fetch-all-pages";
import { readByIds } from "../../../lib/read-by-ids";
import { clearProblems } from "./problems";
import { listActiveServerIds } from "./servers";

type DBClient = SupabaseClient<Database>;

export type DiscordAlertTarget = Database["public"]["Tables"]["discord_alert_targets"]["Row"];
export type DiscordAlertPost = Database["public"]["Tables"]["discord_alert_posts"]["Row"];

// Go-live alerts in streamers' servers. A target is one channel on Twitch and
// where its alert goes; a post is one alert for one stream.
//
// A post is 'sending', then 'live' with its message. The stream's end sets
// ended_at, and once the message says so the post is 'ended'. claimAlertPosts()
// hands out the posts to send again and the ones to end. attempts counts the
// tries since we last knew that the message isn't in Discord.

// ---------------------------------------------------------------------------
// Targets, for the dashboard. Every read and write is scoped to the guild.
// ---------------------------------------------------------------------------

export type AlertTargetInput = Pick<
  Database["public"]["Tables"]["discord_alert_targets"]["Insert"],
  "broadcaster_id" | "broadcaster_login" | "broadcaster_name" | "avatar_url" | "is_own" | "enabled" | "channel_id" | "text" | "ping" | "send_to_followers"
> & { on_end?: AlertOnEnd };
export type AlertOnEnd = "update" | "delete" | "keep";
/** Everything but whose channel it is. */
export type AlertTargetPatch = Partial<Pick<AlertTargetInput, "enabled" | "channel_id" | "text" | "ping" | "on_end" | "send_to_followers">>;

/** The owner's own channel first, then the others by name. */
export async function listAlertTargets(client: DBClient, guildId: string): Promise<DiscordAlertTarget[]> {
  const { data, error } = await client
    .from("discord_alert_targets")
    .select("*")
    .eq("guild_id", guildId)
    .order("is_own", { ascending: false })
    .order("broadcaster_name")
    .order("id");
  if (error) throw error;
  return data;
}

export async function getAlertTarget(client: DBClient, guildId: string, id: string): Promise<DiscordAlertTarget | null> {
  const { data, error } = await client
    .from("discord_alert_targets")
    .select("*")
    .eq("guild_id", guildId)
    .eq("id", id)
    .maybeSingle();
  if (error) throw error;
  return data;
}

/**
 * Null when the server already follows that channel, or already has an own
 * channel. One too many for the plan throws (isDiscordLimitError).
 */
export async function createAlertTarget(client: DBClient, guildId: string, input: AlertTargetInput): Promise<DiscordAlertTarget | null> {
  const { data, error } = await client
    .from("discord_alert_targets")
    .insert({ guild_id: guildId, ...input })
    .select()
    .single();
  if (error && isDuplicateRow(error)) return null;
  if (error) throw error;
  return data;
}

/**
 * Null when the target is gone. A target that is switched on again only counts
 * streams that start after that. With another channel, an alert that couldn't
 * go out is tried again right away.
 */
export async function updateAlertTarget(
  client: DBClient,
  guildId: string,
  id: string,
  patch: AlertTargetPatch,
): Promise<DiscordAlertTarget | null> {
  const current = await getAlertTarget(client, guildId, id);
  if (!current) return null;
  const switchedOn = patch.enabled === true && !current.enabled;

  const { data, error } = await client
    .from("discord_alert_targets")
    .update({ ...patch, ...(switchedOn ? { post_from: new Date().toISOString() } : {}) })
    .eq("guild_id", guildId)
    .eq("id", id)
    .select()
    .maybeSingle();
  if (error) throw error;
  if (data && data.channel_id !== current.channel_id) await wakeWaitingPosts(client, id);
  return data;
}

/** The posts of a target that aren't in Discord, and that wait for a later try. */
async function wakeWaitingPosts(client: DBClient, targetId: string): Promise<void> {
  const { error } = await client
    .from("discord_alert_posts")
    .update({ next_attempt_at: new Date().toISOString() })
    .eq("target_id", targetId)
    .eq("state", "sending")
    .eq("attempts", 0);
  if (error) throw error;
}

/** Its open post stays and ends with the stream. */
export async function deleteAlertTarget(client: DBClient, guildId: string, id: string): Promise<void> {
  const { error } = await client.from("discord_alert_targets").delete().eq("guild_id", guildId).eq("id", id);
  if (error) throw error;
  await clearProblems(client, { guildId, feature: "alerts", subjectId: id });
}

/** Every target of a server only counts streams that start from now on. */
export async function restartAlertTargets(client: DBClient, guildId: string): Promise<void> {
  const { error } = await client
    .from("discord_alert_targets")
    .update({ post_from: new Date().toISOString() })
    .eq("guild_id", guildId);
  if (error) throw error;
}

// ---------------------------------------------------------------------------
// Targets, for the jobs: every server that may post alerts right now
// ---------------------------------------------------------------------------

/** The switched-on targets for one channel, in every server that may post alerts. */
export async function listActiveTargetsOf(client: DBClient, broadcasterId: string): Promise<DiscordAlertTarget[]> {
  const targets = await fetchAllPages((from, to) =>
    client.from("discord_alert_targets").select("*").eq("broadcaster_id", broadcasterId).eq("enabled", true).order("id").range(from, to),
  );
  // Most channels that go live aren't followed by any server.
  return targets.length > 0 ? onlyActive(client, targets) : [];
}

/** The channels to look at, each once, with the switched-on targets that follow it. */
export async function listFollowedChannels(client: DBClient): Promise<Map<string, DiscordAlertTarget[]>> {
  const targets = await fetchAllPages((from, to) =>
    client.from("discord_alert_targets").select("*").eq("enabled", true).order("id").range(from, to),
  );
  const byChannel = new Map<string, DiscordAlertTarget[]>();
  for (const target of await onlyActive(client, targets)) {
    const others = byChannel.get(target.broadcaster_id) ?? [];
    byChannel.set(target.broadcaster_id, [...others, target]);
  }
  return byChannel;
}

async function onlyActive(client: DBClient, targets: DiscordAlertTarget[]): Promise<DiscordAlertTarget[]> {
  const active = await listActiveServerIds(client, "alerts");
  return targets.filter((target) => active.has(target.guild_id));
}

/** Every channel any server follows, also the ones that are off, to refresh its name and picture. */
export async function listTargetBroadcasterIds(client: DBClient): Promise<string[]> {
  const rows = await fetchAllPages((from, to) =>
    client.from("discord_alert_targets").select("broadcaster_id").order("id").range(from, to),
  );
  return [...new Set(rows.map((row) => row.broadcaster_id))];
}

/** A channel's current name and picture, in every server that follows it. */
export async function updateTargetBroadcaster(
  client: DBClient,
  broadcasterId: string,
  { login, name, avatarUrl }: { login: string; name: string; avatarUrl: string | null },
): Promise<void> {
  const { error } = await client
    .from("discord_alert_targets")
    .update({ broadcaster_login: login, broadcaster_name: name, avatar_url: avatarUrl })
    .eq("broadcaster_id", broadcasterId);
  if (error) throw error;
}

// ---------------------------------------------------------------------------
// Posts
// ---------------------------------------------------------------------------

/** The stream an alert is about. */
export interface AlertStream {
  id: string;
  startedAt: string;
  title: string | null;
  category: string | null;
}

/**
 * Makes the post for a stream, claimed for whoever made it: send it, then
 * markAlertPostLive(). Null when there is one for this target and stream
 * already, also when it ended or failed: don't send anything.
 */
export async function openAlertPost(
  client: DBClient,
  target: Pick<DiscordAlertTarget, "id" | "guild_id" | "broadcaster_id" | "channel_id" | "on_end">,
  stream: AlertStream,
): Promise<DiscordAlertPost | null> {
  const { data, error } = await client
    .from("discord_alert_posts")
    .insert({
      target_id: target.id,
      guild_id: target.guild_id,
      broadcaster_id: target.broadcaster_id,
      channel_id: target.channel_id,
      on_end: target.on_end,
      stream_id: stream.id,
      started_at: stream.startedAt,
      title: stream.title,
      category: stream.category,
    })
    .select()
    .single();
  if (error && isDuplicateRow(error)) return null;
  if (error) throw error;
  return data;
}

/** The post of a target's last stream, whatever became of it. */
export async function getLatestAlertPost(client: DBClient, targetId: string): Promise<DiscordAlertPost | null> {
  const { data, error } = await client
    .from("discord_alert_posts")
    .select("*")
    .eq("target_id", targetId)
    .order("started_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (error) throw error;
  return data;
}

/**
 * A stream that came back shortly after it ended keeps its message: the post
 * goes on for the new stream. Only when the post is still as in `post`, so of
 * two processes one gets it. Null for the other one, which posts nothing.
 *
 * A post that has its message comes back without title and category: they no
 * longer match the stream's, so the message is written again, now or at the
 * next look at the stream. A message that was deleted at the end (on_end
 * 'delete', state 'ended') can't go on: open a new post for that one.
 */
export async function moveAlertPost(
  client: DBClient,
  post: Pick<DiscordAlertPost, "id" | "stream_id" | "state">,
  stream: AlertStream,
): Promise<DiscordAlertPost | null> {
  const next =
    post.state === "sending"
      ? { title: stream.title, category: stream.category }
      : { title: null, category: null, state: "live", claimed_at: null };
  const { data, error } = await client
    .from("discord_alert_posts")
    .update({ ...next, stream_id: stream.id, started_at: stream.startedAt, ended_at: null })
    .eq("id", post.id)
    .eq("stream_id", post.stream_id)
    .eq("state", post.state)
    .in("state", ["sending", "live", "ended"])
    .select()
    .maybeSingle();
  if (error && isDuplicateRow(error)) return null;
  if (error) throw error;
  return data;
}

/** Posts to send ('sending') or to end ('live'), also in servers where nothing new starts. See claim_discord_alert_posts(). */
export async function claimAlertPosts(client: DBClient, limit = 50): Promise<DiscordAlertPost[]> {
  const { data, error } = await client.rpc("claim_discord_alert_posts", { p_limit: limit });
  if (error) throw error;
  return data;
}

/**
 * The message is in Discord. False when the post is gone or was marked before.
 * A stream that ended in the meantime is handed out by claimAlertPosts() next.
 */
export async function markAlertPostLive(client: DBClient, id: string, messageId: string): Promise<boolean> {
  const { data, error } = await client
    .from("discord_alert_posts")
    .update({ state: "live", message_id: messageId, claimed_at: null })
    .eq("id", id)
    .in("state", SENT_FROM_STATES)
    .select("id");
  if (error) throw error;
  return data.length > 0;
}

/** What the message says now. Skipped when the post went on to another stream meanwhile. */
export async function saveAlertPostDetails(
  client: DBClient,
  post: Pick<DiscordAlertPost, "id" | "stream_id">,
  { title, category }: Pick<AlertStream, "title" | "category">,
): Promise<void> {
  const { error } = await client
    .from("discord_alert_posts")
    .update({ title, category })
    .eq("id", post.id)
    .eq("stream_id", post.stream_id)
    .eq("state", "live");
  if (error) throw error;
}

/** Tries a post, or the end of one, again from `at`. */
export const retryAlertPostLater = (client: DBClient, id: string, at: Date): Promise<void> =>
  retryPostLater(client, "discord_alert_posts", { id }, at);

/** Sends a post from `at`, as if for the first time: it certainly isn't in Discord. So it can also go to another channel. */
export const giveBackAlertPost = (
  client: DBClient,
  { id, attempts, channel_id }: Pick<DiscordAlertPost, "id" | "attempts" | "channel_id">,
  at: Date,
): Promise<void> => giveBackPost(client, "discord_alert_posts", { id }, { attempts, channel_id }, at);

/**
 * The message is gone, and it never said anything about the stream of this
 * post: claimAlertPosts() hands it out to send as a new one. Skipped when the
 * stream ended or the post changed in the meantime.
 */
export async function sendAlertPostAnew(
  client: DBClient,
  post: Pick<DiscordAlertPost, "id" | "stream_id" | "message_id">,
  { title, category }: Pick<AlertStream, "title" | "category">,
): Promise<void> {
  if (!post.message_id) return;
  const { error } = await client
    .from("discord_alert_posts")
    .update({ title, category, state: "sending", message_id: null, attempts: 0, next_attempt_at: new Date().toISOString() })
    .eq("id", post.id)
    .eq("stream_id", post.stream_id)
    .eq("message_id", post.message_id)
    .eq("state", "live")
    .is("ended_at", null);
  if (error) throw error;
}

/** Gives up sending a post. */
export const failAlertPost = (client: DBClient, id: string): Promise<void> => failPost(client, "discord_alert_posts", { id });

/**
 * Posts whose stream still runs as far as we know, in servers the bot is in,
 * active or not: a server that ended still ends its posts. Without
 * `broadcasterIds`: every channel's.
 */
export async function listOpenAlertPosts(client: DBClient, broadcasterIds?: string[]): Promise<DiscordAlertPost[]> {
  const open = () =>
    client
      .from("discord_alert_posts")
      .select("*, discord_servers!inner(removed_at)")
      .in("state", ["sending", "live"])
      .is("ended_at", null)
      .is("discord_servers.removed_at", null);
  const rows = broadcasterIds
    ? await readByIds(broadcasterIds, (ids) => open().in("broadcaster_id", ids))
    : await fetchAllPages((from, to) => open().order("id").range(from, to));
  return rows.map(({ discord_servers: _server, ...post }) => post);
}

/**
 * The stream is over: claimAlertPosts() hands its posts out to end them.
 * `streamId` null means whichever stream ran. Returns how many posts there are.
 */
export async function endAlertPosts(
  client: DBClient,
  { broadcasterId, streamId, endedAt }: { broadcasterId: string; streamId: string | null; endedAt: Date },
): Promise<number> {
  const posts = endOpenPosts(client, endedAt).eq("broadcaster_id", broadcasterId);
  const { data, error } = await (streamId ? posts.eq("stream_id", streamId) : posts).select("id");
  if (error) throw error;
  return data.length;
}

/** The same for every open post of a server the bot is about to leave. */
export async function endAlertPostsOfServer(client: DBClient, guildId: string, endedAt: Date): Promise<number> {
  const { data, error } = await endOpenPosts(client, endedAt).eq("guild_id", guildId).select("id");
  if (error) throw error;
  return data.length;
}

const endOpenPosts = (client: DBClient, endedAt: Date) =>
  client
    .from("discord_alert_posts")
    .update({ ended_at: endedAt.toISOString(), next_attempt_at: new Date().toISOString() })
    .in("state", ["sending", "live"])
    .is("ended_at", null);

/**
 * The message says that the stream is over, or is deleted. False when the post
 * went on to a new stream meanwhile: write its message as live again.
 */
export async function markAlertPostEnded(client: DBClient, post: Pick<DiscordAlertPost, "id" | "stream_id">): Promise<boolean> {
  const { data, error } = await client
    .from("discord_alert_posts")
    .update({ state: "ended", title: null, category: null, claimed_at: null })
    .eq("id", post.id)
    .eq("stream_id", post.stream_id)
    .eq("state", "live")
    .not("ended_at", "is", null)
    .select("id");
  if (error) throw error;
  return data.length > 0;
}
