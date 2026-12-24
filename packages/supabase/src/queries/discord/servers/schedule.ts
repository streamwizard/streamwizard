import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "../../../types/supabase";
import { isDuplicateRow } from "../../../lib/discord-posts";
import { fetchAllPages } from "../../../lib/fetch-all-pages";
import { listActiveServerIds } from "./servers";

type DBClient = SupabaseClient<Database>;

export type DiscordScheduleEvent = Database["public"]["Tables"]["discord_schedule_events"]["Row"];
export type ScheduleEventKey = Pick<DiscordScheduleEvent, "guild_id" | "twitch_segment_id">;
const keyOf = ({ guild_id, twitch_segment_id }: ScheduleEventKey) => ({ guild_id, twitch_segment_id });

// The Twitch schedule as events in a streamer's Discord server, one row per
// planned stream. 'creating': the row is there, the event may not be.
// 'ready': it has its event. 'gone': somebody deleted the event in Discord, so
// it isn't made again.

/** Every row of a server, the first stream first. */
export async function listScheduleEvents(client: DBClient, guildId: string): Promise<DiscordScheduleEvent[]> {
  return fetchAllPages((from, to) =>
    client
      .from("discord_schedule_events")
      .select("*")
      .eq("guild_id", guildId)
      .order("starts_at", { ascending: true })
      .order("twitch_segment_id")
      .range(from, to),
  );
}

/** Makes the row before the event, claimed for whoever made it: create the event. Null when there is a row already. */
export async function openScheduleEvent(
  client: DBClient,
  key: ScheduleEventKey,
  startsAt: string,
): Promise<DiscordScheduleEvent | null> {
  const { data, error } = await client
    .from("discord_schedule_events")
    .insert({ ...keyOf(key), starts_at: startsAt })
    .select()
    .single();
  if (error && isDuplicateRow(error)) return null;
  if (error) throw error;
  return data;
}

/**
 * Takes over a row that has been 'creating' since before `claimedBefore`:
 * whoever had it stopped halfway. Look for the event in Discord's own list
 * before making it. False when somebody else has the row.
 */
export async function claimStaleScheduleEvent(client: DBClient, key: ScheduleEventKey, claimedBefore: Date): Promise<boolean> {
  const { data, error } = await client
    .from("discord_schedule_events")
    .update({ claimed_at: new Date().toISOString() })
    .match(keyOf(key))
    .eq("state", "creating")
    .or(`claimed_at.is.null,claimed_at.lt.${claimedBefore.toISOString()}`)
    .select("twitch_segment_id");
  if (error) throw error;
  return data.length > 0;
}

/** The event is in Discord as described here, new or changed. */
export async function saveScheduleEvent(
  client: DBClient,
  key: ScheduleEventKey,
  { discordEventId, startsAt, fingerprint }: { discordEventId: string; startsAt: string; fingerprint: string },
): Promise<void> {
  const { error } = await client
    .from("discord_schedule_events")
    .update({ state: "ready", discord_event_id: discordEventId, starts_at: startsAt, fingerprint, claimed_at: null })
    .match(keyOf(key));
  if (error) throw error;
}

/** Somebody deleted the event in Discord: the row stays, so we don't make it again. */
export async function markScheduleEventGone(client: DBClient, key: ScheduleEventKey): Promise<void> {
  const { error } = await client
    .from("discord_schedule_events")
    .update({ state: "gone", claimed_at: null })
    .match(keyOf(key));
  if (error) throw error;
}

/** After we deleted the event ourselves, or when it was never made. The stream can get an event again. */
export async function deleteScheduleEvent(client: DBClient, key: ScheduleEventKey): Promise<void> {
  const { error } = await client.from("discord_schedule_events").delete().match(keyOf(key));
  if (error) throw error;
}

/**
 * Our events for streams still to come, in servers the bot is in where the
 * schedule is no longer on: switched off, or the server ended. Delete each in
 * Discord, then its row.
 */
export async function listScheduleEventsToRemove(client: DBClient): Promise<DiscordScheduleEvent[]> {
  const now = new Date().toISOString();
  const [rows, active] = await Promise.all([
    fetchAllPages((from, to) =>
      client
        .from("discord_schedule_events")
        .select("*, discord_servers!inner(removed_at)")
        .is("discord_servers.removed_at", null)
        .neq("state", "gone")
        .gt("starts_at", now)
        .order("guild_id")
        .order("twitch_segment_id")
        .range(from, to),
    ),
    listActiveServerIds(client, "schedule"),
  ]);
  return rows
    .filter((row) => !active.has(row.guild_id))
    .map(({ discord_servers: _server, ...event }) => event);
}
