import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "../../../types/supabase";

type DBClient = SupabaseClient<Database>;

// The 30 days before a streamer started counting. The bot reads the messages of
// those days once and saves totals, so the page is full on its first day.

export type DiscordHistory = Database["public"]["Tables"]["discord_analytics_history"]["Row"];

const COLUMNS = "guild_id, from_at, until_at, channels_total, done_channels, finished_at";

/** What was written in a quarter of an hour, in one channel. */
export interface HistoryQuarter {
  /** When it starts. */
  at: string;
  messages: number;
  reactions: number;
  replies: number;
  files: number;
  thread_messages: number;
  emoji: { emoji: string; times: number }[];
}

/** Prepares the days to read. Does nothing for a server that had this, or that doesn't count. */
export async function openDiscordHistory(client: DBClient, guildId: string): Promise<void> {
  const { error } = await client.rpc("open_discord_history", { p_guild_id: guildId });
  if (error) throw error;
}

/** The servers where the reading isn't done. */
export async function listOpenDiscordHistory(client: DBClient): Promise<DiscordHistory[]> {
  const { data, error } = await client.from("discord_analytics_history").select(COLUMNS).is("finished_at", null).order("guild_id");
  if (error) throw error;
  return data;
}

/** How far the reading is. Null: the bot didn't start with it. */
export async function getDiscordHistory(client: DBClient, guildId: string): Promise<DiscordHistory | null> {
  const { data, error } = await client.from("discord_analytics_history").select(COLUMNS).eq("guild_id", guildId).maybeSingle();
  if (error) throw error;
  return data;
}

export async function updateDiscordHistory(
  client: DBClient,
  guildId: string,
  changes: Partial<Pick<DiscordHistory, "channels_total" | "finished_at">>,
): Promise<void> {
  const { error } = await client.from("discord_analytics_history").update(changes).eq("guild_id", guildId);
  if (error) throw error;
}

/** Saves everything that was read in one channel, under the channel it counts for. The same channel again adds nothing. */
export async function addDiscordHistory(
  client: DBClient,
  guildId: string,
  { channelId, underId, quarters }: { channelId: string; underId: string; quarters: readonly HistoryQuarter[] },
): Promise<void> {
  const { error } = await client.rpc("add_discord_history", {
    p_guild_id: guildId,
    p_channel_id: channelId,
    p_under_id: underId,
    p_quarters: quarters.map((quarter) => ({ ...quarter, emoji: quarter.emoji.map((emoji) => ({ ...emoji })) })),
  });
  if (error) throw error;
}
