import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "../../../types/supabase";
import { isDuplicateRow } from "../../../lib/discord-posts";
import { fetchAllPages } from "../../../lib/fetch-all-pages";
import { clearProblems } from "./problems";
import { listActiveServers } from "./servers";

type DBClient = SupabaseClient<Database>;

export type DiscordStatChannel = Database["public"]["Tables"]["discord_stat_channels"]["Row"];
export type StatChannelKind = "followers" | "members" | "live";

// Channels of a streamer's server whose name shows a number.

export interface StatChannelInput {
  channel_id: string;
  kind: StatChannelKind;
  /** Up to 90 characters, with {value} where the number goes. */
  template: string;
}

/** The dashboard's list, oldest first. */
export async function listStatChannels(client: DBClient, guildId: string): Promise<DiscordStatChannel[]> {
  const { data, error } = await client
    .from("discord_stat_channels")
    .select("*")
    .eq("guild_id", guildId)
    .order("created_at", { ascending: true });
  if (error) throw error;
  return data;
}

/** Null when that channel already shows a number. One too many for the plan throws (isDiscordLimitError). */
export async function createStatChannel(client: DBClient, guildId: string, input: StatChannelInput): Promise<DiscordStatChannel | null> {
  const { data, error } = await client
    .from("discord_stat_channels")
    .insert({ guild_id: guildId, ...input })
    .select()
    .single();
  if (error && isDuplicateRow(error)) return null;
  if (error) throw error;
  return data;
}

/** Null when it is gone. */
export async function updateStatChannel(
  client: DBClient,
  guildId: string,
  id: string,
  patch: Partial<Pick<StatChannelInput, "kind" | "template">>,
): Promise<DiscordStatChannel | null> {
  const { data, error } = await client
    .from("discord_stat_channels")
    .update(patch)
    .eq("guild_id", guildId)
    .eq("id", id)
    .select()
    .maybeSingle();
  if (error) throw error;
  return data;
}

/** The channel in Discord stays, with the last name it got. */
export async function deleteStatChannel(client: DBClient, guildId: string, id: string): Promise<void> {
  const { error } = await client.from("discord_stat_channels").delete().eq("guild_id", guildId).eq("id", id);
  if (error) throw error;
  await clearProblems(client, { guildId, feature: "stats", subjectId: id });
}

export interface StatChannelToUpdate {
  channel: DiscordStatChannel;
  /** The owner's Twitch channel, for followers and live. Null when they have none connected. */
  broadcasterId: string | null;
}

/** The channels that weren't renamed since `renamedBefore`, in every server with statistics on. */
export async function listStatChannelsToUpdate(client: DBClient, renamedBefore: Date): Promise<StatChannelToUpdate[]> {
  const servers = await listActiveServers(client, { feature: "stats" });
  const broadcasterIds = new Map(servers.map(({ server, broadcasterId }) => [server.guild_id, broadcasterId]));
  const channels = await fetchAllPages((from, to) =>
    client
      .from("discord_stat_channels")
      .select("*")
      .or(`last_changed_at.is.null,last_changed_at.lt.${renamedBefore.toISOString()}`)
      .order("id")
      .range(from, to),
  );
  return channels.flatMap((channel) => {
    const broadcasterId = broadcasterIds.get(channel.guild_id);
    return broadcasterId === undefined ? [] : [{ channel, broadcasterId }];
  });
}

/**
 * Takes the one rename Discord allows a channel in a while, right before the
 * call. Of two processes one gets true. A rename that then fails waits for the
 * next time.
 */
export async function claimStatChannelRename(
  client: DBClient,
  channel: Pick<DiscordStatChannel, "id" | "last_changed_at">,
): Promise<boolean> {
  const claim = client
    .from("discord_stat_channels")
    .update({ last_changed_at: new Date().toISOString() })
    .eq("id", channel.id);
  const { data, error } = await (channel.last_changed_at
    ? claim.eq("last_changed_at", channel.last_changed_at)
    : claim.is("last_changed_at", null)
  ).select("id");
  if (error) throw error;
  return data.length > 0;
}

/** The name the channel has now, to skip a rename that changes nothing. */
export async function saveStatChannelName(client: DBClient, id: string, name: string): Promise<void> {
  const { error } = await client.from("discord_stat_channels").update({ last_name: name }).eq("id", id);
  if (error) throw error;
}
