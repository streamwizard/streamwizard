import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "../../../types/supabase";

type DBClient = SupabaseClient<Database>;
type Tables = Database["public"]["Tables"];

export type AnalyticsDay = Omit<Tables["discord_analytics_days"]["Row"], "guild_id">;
export type AnalyticsStream = Omit<Tables["discord_analytics_streams"]["Row"], "guild_id">;
export type AnalyticsChannel = Database["public"]["Functions"]["discord_analytics_top_channels"]["Returns"][number];
export type AnalyticsEmoji = Database["public"]["Functions"]["discord_analytics_top_emoji"]["Returns"][number];
export type AnalyticsHour = Database["public"]["Functions"]["discord_analytics_week"]["Returns"][number];

// How busy a streamer's server is. Only totals: what is counted per member is read in member-numbers.ts.
// Days are written as "2027-03-01" and are days in the time zone of the server.

// ---------------------------------------------------------------------------
// For the bot
// ---------------------------------------------------------------------------

/** What happened in one channel since the last time. */
export interface ChannelActivity {
  id: string;
  messages: number;
  reactions: number;
  voice_seconds: number;
}

/** What one member did since the last time, in all channels together. */
export interface MemberActivity {
  id: string;
  messages: number;
  reactions: number;
  voice_seconds: number;
}

/** What happened in one server since the last time. */
export interface ServerActivity {
  guild_id: string;
  /** How long was counted, also when nothing happened. */
  seconds: number;
  members: number;
  joins: number;
  leaves: number;
  /** Out of `leaves`: who joined less than a week before. */
  left_early: number;
  /** Out of the messages: answers, ones with a picture or file, and ones in a thread. */
  replies: number;
  files: number;
  thread_messages: number;
  /** How many people were talking when the bot looked. */
  voice_peak: number;
  boosts: number;
  channels: ChannelActivity[];
  emoji: { emoji: string; times: number }[];
  /** Empty where the streamer doesn't count per member. The database leaves out who said no. */
  people: MemberActivity[];
}

/** What the bot counted, in one go. */
export interface ActivityBatch {
  /** The same one again when it has to be sent twice: it counts once. */
  id: string;
  at: Date;
  servers: ServerActivity[];
}

/** Adds what the bot counted. Servers that have this switched off are left out. */
export async function addDiscordActivity(client: DBClient, { id, at, servers }: ActivityBatch): Promise<void> {
  const { error } = await client.rpc("add_discord_activity", {
    p_batch_id: id,
    p_at: at.toISOString(),
    p_servers: servers.map((server) => ({
      ...server,
      channels: server.channels.map((channel) => ({ ...channel })),
      emoji: server.emoji.map((emoji) => ({ ...emoji })),
      people: server.people.map((member) => ({ ...member })),
    })),
  });
  if (error) throw error;
}

// ---------------------------------------------------------------------------
// Which channels count
// ---------------------------------------------------------------------------

/** The channels the streamer chose about, by id, and whether each counts. The bot decides about the others. */
export async function getCountedChannels(client: DBClient, guildId: string): Promise<Map<string, boolean>> {
  const { data, error } = await client.from("discord_analytics_channels").select("channel_id, counted").eq("guild_id", guildId);
  if (error) throw error;
  return new Map(data.map((row) => [row.channel_id, row.counted]));
}

/** Saves what the streamer chose. Channels that aren't in `choices` keep what they had. */
export async function saveCountedChannels(client: DBClient, guildId: string, choices: ReadonlyMap<string, boolean>): Promise<void> {
  if (choices.size === 0) return;
  const rows = [...choices].map(([channel_id, counted]) => ({ guild_id: guildId, channel_id, counted }));
  const { error } = await client.from("discord_analytics_channels").upsert(rows, { onConflict: "guild_id,channel_id" });
  if (error) throw error;
}

// ---------------------------------------------------------------------------
// For the dashboard
// ---------------------------------------------------------------------------

/** From the first day up to and including the last. */
export interface DayRange {
  from: string;
  to: string;
}

/** The days that were counted, oldest first. At most a year at once. */
export async function listAnalyticsDays(client: DBClient, guildId: string, { from, to }: DayRange): Promise<AnalyticsDay[]> {
  const { data, error } = await client
    .from("discord_analytics_days")
    .select(
      "day, messages, reactions, voice_seconds, joins, leaves, members, counted_seconds, read_seconds, live_seconds, live_read_seconds, live_messages, live_voice_seconds, left_early, replies, files, thread_messages, voice_peak, boosts, active_members",
    )
    .eq("guild_id", guildId)
    .gte("day", from)
    .lte("day", to)
    .order("day");
  if (error) throw error;
  return data;
}

/** The first day that was counted, or null when nothing was. */
export async function getFirstAnalyticsDay(client: DBClient, guildId: string): Promise<string | null> {
  const { data, error } = await client
    .from("discord_analytics_days")
    .select("day")
    .eq("guild_id", guildId)
    .order("day")
    .limit(1)
    .maybeSingle();
  if (error) throw error;
  return data?.day ?? null;
}

/** The channels of the range, busiest first, next to what they had from `before` up to the range. */
export async function listTopChannels(
  client: DBClient,
  guildId: string,
  { before, from, to }: DayRange & { before: string },
): Promise<AnalyticsChannel[]> {
  const { data, error } = await client.rpc("discord_analytics_top_channels", {
    p_guild_id: guildId,
    p_before: before,
    p_from: from,
    p_to: to,
  });
  if (error) throw error;
  return data;
}

export type ChannelDay = Pick<Tables["discord_analytics_channel_days"]["Row"], "day" | "messages" | "reactions" | "voice_seconds">;

/** The days on which something happened in one channel, oldest first. */
export async function listChannelDays(client: DBClient, guildId: string, channelId: string, { from, to }: DayRange): Promise<ChannelDay[]> {
  const { data, error } = await client
    .from("discord_analytics_channel_days")
    .select("day, messages, reactions, voice_seconds")
    .eq("guild_id", guildId)
    .eq("channel_id", channelId)
    .gte("day", from)
    .lte("day", to)
    .order("day");
  if (error) throw error;
  return data;
}

/** What people react with most. One of a server is written as "<:name:id>". */
export async function listTopEmoji(client: DBClient, guildId: string, { from, to }: DayRange, limit: number): Promise<AnalyticsEmoji[]> {
  const { data, error } = await client.rpc("discord_analytics_top_emoji", { p_guild_id: guildId, p_from: from, p_to: to, p_limit: limit });
  if (error) throw error;
  return data;
}

/** What happens in each hour of the week. Goes back 90 days at most. */
export async function getAnalyticsWeek(
  client: DBClient,
  guildId: string,
  { from, to, timeZone }: DayRange & { timeZone: string },
): Promise<AnalyticsHour[]> {
  const { data, error } = await client.rpc("discord_analytics_week", {
    p_guild_id: guildId,
    p_from: from,
    p_to: to,
    p_time_zone: timeZone,
  });
  if (error) throw error;
  return data;
}

/** The last streams, newest first. */
export async function listAnalyticsStreams(client: DBClient, guildId: string, limit: number): Promise<AnalyticsStream[]> {
  const { data, error } = await client
    .from("discord_analytics_streams")
    .select("stream_id, title, started_at, ended_at, messages, voice_seconds, joins")
    .eq("guild_id", guildId)
    .order("ended_at", { ascending: false })
    .limit(limit);
  if (error) throw error;
  return data;
}
