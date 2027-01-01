import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "../../../types/supabase";
import { failPost, isDuplicateRow, retryPostLater, SENT_FROM_STATES } from "../../../lib/discord-posts";
import { fetchAllPages } from "../../../lib/fetch-all-pages";
import { readByIds } from "../../../lib/read-by-ids";
import { clearProblems } from "./problems";
import { listActiveServerIds } from "./servers";

type DBClient = SupabaseClient<Database>;

export type DiscordClipRule = Database["public"]["Tables"]["discord_clip_rules"]["Row"];
export type DiscordClipPost = Database["public"]["Tables"]["discord_clip_posts"]["Row"];
type Clip = Database["public"]["Tables"]["clips"]["Row"];

// New clips in a channel of a streamer's server. A rule says which clips and
// where; a post is one clip that one rule posted. A post is 'sending', then
// 'posted' or 'failed'.

// ---------------------------------------------------------------------------
// Rules, for the dashboard. Every read and write is scoped to the guild.
// ---------------------------------------------------------------------------

export type ClipRuleInput = Pick<
  Database["public"]["Tables"]["discord_clip_rules"]["Insert"],
  "enabled" | "channel_id" | "folder_id" | "min_views" | "text" | "send_to_followers"
> & { scope?: ClipRuleScope };
/** Scope 'folder' without a folder (it was deleted) posts nothing. */
export type ClipRuleScope = "all" | "folder";

export async function listClipRules(client: DBClient, guildId: string): Promise<DiscordClipRule[]> {
  const { data, error } = await client
    .from("discord_clip_rules")
    .select("*")
    .eq("guild_id", guildId)
    .order("created_at", { ascending: true });
  if (error) throw error;
  return data;
}

export async function getClipRule(client: DBClient, guildId: string, id: string): Promise<DiscordClipRule | null> {
  const { data, error } = await client
    .from("discord_clip_rules")
    .select("*")
    .eq("guild_id", guildId)
    .eq("id", id)
    .maybeSingle();
  if (error) throw error;
  return data;
}

/** One too many for the plan throws (isDiscordLimitError). */
export async function createClipRule(client: DBClient, guildId: string, input: ClipRuleInput): Promise<DiscordClipRule> {
  const { data, error } = await client
    .from("discord_clip_rules")
    .insert({ guild_id: guildId, ...input })
    .select()
    .single();
  if (error) throw error;
  return data;
}

/** What decides which clips a rule posts. */
const MATCHING_COLUMNS = ["scope", "folder_id", "min_views"] as const;

/**
 * Null when the rule is gone. A rule that is switched on again, or that picks
 * other clips than before, starts from now: it doesn't post a week of older
 * clips that match all of a sudden.
 */
export async function updateClipRule(
  client: DBClient,
  guildId: string,
  id: string,
  patch: Partial<ClipRuleInput>,
): Promise<DiscordClipRule | null> {
  const current = await getClipRule(client, guildId, id);
  if (!current) return null;
  const startsOver =
    (patch.enabled === true && !current.enabled) ||
    MATCHING_COLUMNS.some((column) => patch[column] !== undefined && patch[column] !== current[column]);

  const { data, error } = await client
    .from("discord_clip_rules")
    .update({ ...patch, ...(startsOver ? { post_from: new Date().toISOString() } : {}) })
    .eq("guild_id", guildId)
    .eq("id", id)
    .select()
    .maybeSingle();
  if (error) throw error;
  return data;
}

export async function deleteClipRule(client: DBClient, guildId: string, id: string): Promise<void> {
  const { error } = await client.from("discord_clip_rules").delete().eq("guild_id", guildId).eq("id", id);
  if (error) throw error;
  await clearProblems(client, { guildId, feature: "clips", subjectId: id });
}

/** Every rule of a server only posts clips from now on. */
export async function restartClipRules(client: DBClient, guildId: string): Promise<void> {
  const { error } = await client
    .from("discord_clip_rules")
    .update({ post_from: new Date().toISOString() })
    .eq("guild_id", guildId);
  if (error) throw error;
}

// ---------------------------------------------------------------------------
// Which clips have to go out
// ---------------------------------------------------------------------------

/** A rule of a server that may post clips, with the account whose clips it posts. */
export interface ActiveClipRule {
  rule: DiscordClipRule;
  userId: string;
}

/** The switched-on rules of every server that may post clips. */
export async function listActiveClipRules(client: DBClient): Promise<ActiveClipRule[]> {
  const [rules, active] = await Promise.all([
    fetchAllPages((from, to) =>
      client
        .from("discord_clip_rules")
        .select("*, discord_servers!inner(user_id)")
        .eq("enabled", true)
        .order("id")
        .range(from, to),
    ),
    listActiveServerIds(client, "clips"),
  ]);
  return rules
    .filter((rule) => active.has(rule.guild_id))
    .map(({ discord_servers: server, ...rule }) => ({ rule, userId: server.user_id }));
}

const DAY_MS = 24 * 60 * 60_000;
/** A clip that didn't go out within this time isn't posted any more. */
const CLIP_WINDOW_MS = 7 * DAY_MS;
/** Twitch clip ids are up to about 60 characters, so fewer fit in a request URL. */
const CLIP_IDS_PER_REQUEST = 50;

const CLIP_COLUMNS =
  "twitch_clip_id, title, url, creator_name, broadcaster_name, game_name, thumbnail_url, duration, view_count, created_at_twitch";
/** What a post says about a clip. */
export type ClipToPost = Pick<
  Clip,
  | "twitch_clip_id"
  | "title"
  | "url"
  | "creator_name"
  | "broadcaster_name"
  | "game_name"
  | "thumbnail_url"
  | "duration"
  | "view_count"
  | "created_at_twitch"
>;

/** Since when clips count for a rule: post_from, and never more than a week ago. */
function postingSince(rule: Pick<DiscordClipRule, "post_from">): string {
  return new Date(Math.max(Date.parse(rule.post_from), Date.now() - CLIP_WINDOW_MS)).toISOString();
}

/** The clips a rule has no post for yet, whatever their views. Oldest first; for a folder: first put in, first out. */
async function listUnpostedClipIds(client: DBClient, { rule, userId }: ActiveClipRule): Promise<string[]> {
  if (rule.scope === "folder" && !rule.folder_id) return [];
  const since = postingSince(rule);
  // A clip is posted after it is made, so for new clips older posts say
  // nothing. One in a folder can have been posted long before it was put there.
  const postedSince = rule.scope === "folder" ? rule.created_at : since;
  const [ids, posts] = await Promise.all([
    rule.folder_id && rule.scope === "folder"
      ? listFiledClipIds(client, { folderId: rule.folder_id, userId, since })
      : listNewClipIds(client, { userId, since }),
    fetchAllPages((from, to) =>
      client
        .from("discord_clip_posts")
        .select("twitch_clip_id")
        .eq("rule_id", rule.id)
        .gte("created_at", postedSince)
        .order("twitch_clip_id")
        .range(from, to),
    ),
  ]);
  const posted = new Set(posts.map((post) => post.twitch_clip_id));
  return ids.filter((id) => !posted.has(id));
}

async function listNewClipIds(client: DBClient, { userId, since }: { userId: string; since: string }): Promise<string[]> {
  const clips = await fetchAllPages((from, to) =>
    client
      .from("clips")
      .select("twitch_clip_id")
      .eq("user_id", userId)
      .gte("created_at_twitch", since)
      .order("created_at_twitch", { ascending: true })
      .order("id")
      .range(from, to),
  );
  return clips.map((clip) => clip.twitch_clip_id);
}

async function listFiledClipIds(
  client: DBClient,
  { folderId, userId, since }: { folderId: string; userId: string; since: string },
): Promise<string[]> {
  const filed = await fetchAllPages((from, to) =>
    client
      .from("clip_folder_junction")
      .select("clip_id")
      .eq("folder_id", folderId)
      .eq("user_id", userId)
      .gte("created_at", since)
      .order("created_at", { ascending: true })
      .order("id")
      .range(from, to),
  );
  return filed.map((row) => row.clip_id);
}

/** The clips themselves, in the order of `ids`. One we don't have is left out. */
async function readClips(client: DBClient, ids: string[], which: "on_twitch" | "deleted_too" = "on_twitch"): Promise<ClipToPost[]> {
  const clips = await readByIds(
    ids,
    (some) => {
      const query = client.from("clips").select(CLIP_COLUMNS).in("twitch_clip_id", some);
      return which === "on_twitch" ? query.eq("gone_from_twitch", false) : query;
    },
    CLIP_IDS_PER_REQUEST,
  );
  const byId = new Map(clips.map((clip) => [clip.twitch_clip_id, clip]));
  return ids.flatMap((id) => byId.get(id) ?? []);
}

const hasEnoughViews = (clip: ClipToPost, rule: DiscordClipRule) => (clip.view_count ?? 0) >= rule.min_views;

/**
 * The next clips a rule has to post, oldest first: made (for a folder: put in
 * it) after the rule's post_from and in the last week, with enough views and
 * not posted by this rule before.
 */
export async function listClipsToPost(client: DBClient, active: ActiveClipRule, limit = 5): Promise<ClipToPost[]> {
  const ids = await listUnpostedClipIds(client, active);
  const found: ClipToPost[] = [];
  for (let i = 0; i < ids.length && found.length < limit; i += CLIP_IDS_PER_REQUEST) {
    const clips = await readClips(client, ids.slice(i, i + CLIP_IDS_PER_REQUEST));
    found.push(...clips.filter((clip) => hasEnoughViews(clip, active.rule)));
  }
  return found.slice(0, limit);
}

/** The ids of clips a rule only waits for views of, to ask Twitch for new counts. Save those with upsertClips(). */
export async function listClipsShortOfViews(client: DBClient, active: ActiveClipRule): Promise<string[]> {
  if (active.rule.min_views === 0) return [];
  const clips = await readClips(client, await listUnpostedClipIds(client, active));
  return clips.filter((clip) => !hasEnoughViews(clip, active.rule)).map((clip) => clip.twitch_clip_id);
}

/** Enough to pick from in a list, and Discord shows no more. */
const CLIPS_FOUND = 25;
/** What counts as the best clips of a channel, to take a random one from. */
const BEST_CLIPS = 50;

/** The clips of an account with this text in the title, most viewed first. Without text its most viewed clips. */
export async function searchClips(client: DBClient, userId: string, text: string): Promise<ClipToPost[]> {
  let query = client.from("clips").select(CLIP_COLUMNS).eq("user_id", userId).eq("gone_from_twitch", false);
  if (text) query = query.ilike("title", `%${text.replace(/[%_\\]/g, "\\$&")}%`);
  const { data, error } = await query.order("view_count", { ascending: false, nullsFirst: false }).order("id").limit(CLIPS_FOUND);
  if (error) throw error;
  return data;
}

/** One of an account's best clips, by chance. Null when it has none. */
export async function pickBestClip(client: DBClient, userId: string): Promise<ClipToPost | null> {
  const { data, error } = await client
    .from("clips")
    .select(CLIP_COLUMNS)
    .eq("user_id", userId)
    .eq("gone_from_twitch", false)
    .order("view_count", { ascending: false, nullsFirst: false })
    .order("id")
    .limit(BEST_CLIPS);
  if (error) throw error;
  return data[Math.floor(Math.random() * data.length)] ?? null;
}

/** A clip somebody picked, only when it is of this account and still on Twitch. */
export async function getClipOf(client: DBClient, userId: string, twitchClipId: string): Promise<ClipToPost | null> {
  const { data, error } = await client
    .from("clips")
    .select(CLIP_COLUMNS)
    .eq("user_id", userId)
    .eq("twitch_clip_id", twitchClipId)
    .eq("gone_from_twitch", false)
    .maybeSingle();
  if (error) throw error;
  return data;
}

/** One clip, for a post that is sent again. Null when we no longer have it, or Twitch doesn't. */
export async function getClipToPost(client: DBClient, twitchClipId: string): Promise<ClipToPost | null> {
  const { data, error } = await client
    .from("clips")
    .select(CLIP_COLUMNS)
    .eq("twitch_clip_id", twitchClipId)
    .eq("gone_from_twitch", false)
    .maybeSingle();
  if (error) throw error;
  return data;
}

// ---------------------------------------------------------------------------
// Posts
// ---------------------------------------------------------------------------

export type PostedClip = Pick<
  DiscordClipPost,
  "rule_id" | "twitch_clip_id" | "channel_id" | "message_id" | "created_at"
> & {
  /** Null when we no longer have the clip. */
  clip: ClipToPost | null;
};

/** What the rules of a server posted lately, newest first. Without what is still on its way or never went out. */
export async function listPostedClips(client: DBClient, guildId: string, limit = 10): Promise<PostedClip[]> {
  const { data: posts, error } = await client
    .from("discord_clip_posts")
    .select("rule_id, twitch_clip_id, channel_id, message_id, created_at")
    .eq("guild_id", guildId)
    .eq("state", "posted")
    .order("created_at", { ascending: false })
    .order("twitch_clip_id")
    .limit(limit);
  if (error) throw error;
  // What was posted stays in the list, also when the clip was deleted since.
  const clips = await readClips(client, posts.map((post) => post.twitch_clip_id), "deleted_too");
  const byId = new Map(clips.map((clip) => [clip.twitch_clip_id, clip]));
  return posts.map((post) => ({ ...post, clip: byId.get(post.twitch_clip_id) ?? null }));
}

type ClipPostKey = Pick<DiscordClipPost, "rule_id" | "twitch_clip_id">;
const keyOf = ({ rule_id, twitch_clip_id }: ClipPostKey) => ({ rule_id, twitch_clip_id });

/** Makes the post of a clip, claimed for whoever made it: send it. Null when this rule has one already. */
export async function openClipPost(
  client: DBClient,
  rule: Pick<DiscordClipRule, "id" | "guild_id" | "channel_id">,
  twitchClipId: string,
): Promise<DiscordClipPost | null> {
  const { data, error } = await client
    .from("discord_clip_posts")
    .insert({ rule_id: rule.id, twitch_clip_id: twitchClipId, guild_id: rule.guild_id, channel_id: rule.channel_id })
    .select()
    .single();
  if (error && isDuplicateRow(error)) return null;
  if (error) throw error;
  return data;
}

/** Posts whose sender stopped halfway or got no answer. See claim_discord_clip_posts(). */
export async function claimClipPosts(client: DBClient, limit = 50): Promise<DiscordClipPost[]> {
  const { data, error } = await client.rpc("claim_discord_clip_posts", { p_limit: limit });
  if (error) throw error;
  return data;
}

export async function markClipPosted(client: DBClient, post: ClipPostKey, messageId: string): Promise<void> {
  const { error } = await client
    .from("discord_clip_posts")
    .update({ state: "posted", message_id: messageId, claimed_at: null })
    .match(keyOf(post))
    .in("state", SENT_FROM_STATES);
  if (error) throw error;
}

export const retryClipPostLater = (client: DBClient, post: ClipPostKey, at: Date): Promise<void> =>
  retryPostLater(client, "discord_clip_posts", keyOf(post), at);

/**
 * The clip certainly isn't in Discord: its row goes, so the rule posts it again
 * in its turn (listClipsToPost). Not once somebody else claimed it: they may be
 * sending it now.
 */
export async function takeBackClipPost(client: DBClient, post: ClipPostKey & Pick<DiscordClipPost, "attempts">): Promise<void> {
  const { error } = await client
    .from("discord_clip_posts")
    .delete()
    .match(keyOf(post))
    .eq("state", "sending")
    .eq("attempts", post.attempts);
  if (error) throw error;
}

/** Never posts it. */
export const failClipPost = (client: DBClient, post: ClipPostKey): Promise<void> =>
  failPost(client, "discord_clip_posts", keyOf(post));
