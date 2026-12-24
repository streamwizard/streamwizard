import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "../../../types/supabase";
import { nextScheduleRun } from "./message-schedule-times";
import { clearProblems } from "./problems";

type DBClient = SupabaseClient<Database>;
type Schedules = Database["public"]["Tables"]["discord_message_schedules"];

export type DiscordMessageSchedule = Schedules["Row"];

// Timed messages in streamers' servers: a message from the builder that goes
// out once or again and again. The bot claims the ones that are due, posts
// them, and says how it went.

/** The shortest and the longest time between two posts, in minutes; the table's check. */
export const SCHEDULE_EVERY_MIN = 60;
export const SCHEDULE_EVERY_MAX = 525_600;

export interface MessageScheduleInput {
  message_id: string;
  channel_id: string;
  /** Null: only once. */
  every_minutes: number | null;
  /** IANA zone, for the time on the clock (isValidTimeZone in queries/tickets/hours). */
  timezone: string;
  next_run_at: string;
  enabled: boolean;
  /** Delete the last post when the next one is up. */
  delete_previous: boolean;
}

/**
 * Why a schedule wasn't saved.
 *   gone          the schedule was deleted
 *   message_gone  the message was deleted, or it isn't this server's
 *   in_the_past   it goes out once, and that moment has passed
 */
export type ScheduleRefusal = "gone" | "message_gone" | "in_the_past";
export type SavedMessageSchedule = { schedule: DiscordMessageSchedule } | { refused: ScheduleRefusal };

/** The next one to go out on top, the ones that are off at the bottom. */
export async function listMessageSchedules(client: DBClient, guildId: string): Promise<DiscordMessageSchedule[]> {
  const { data, error } = await client
    .from("discord_message_schedules")
    .select("*")
    .eq("guild_id", guildId)
    .order("enabled", { ascending: false })
    .order("next_run_at", { ascending: true })
    .order("id");
  if (error) throw error;
  return data;
}

export async function getMessageSchedule(
  client: DBClient,
  guildId: string,
  id: string,
): Promise<DiscordMessageSchedule | null> {
  const { data, error } = await client
    .from("discord_message_schedules")
    .select("*")
    .eq("guild_id", guildId)
    .eq("id", id)
    .maybeSingle();
  if (error) throw error;
  return data;
}

/** A message only goes out in the server it was made for. */
async function isMessageOfServer(client: DBClient, guildId: string, messageId: string): Promise<boolean> {
  const { data, error } = await client
    .from("discord_built_messages")
    .select("id")
    .eq("guild_id", guildId)
    .eq("id", messageId)
    .maybeSingle();
  if (error) throw error;
  return data !== null;
}

/** A first moment that has passed moves to the next one. One too many for the plan throws (isDiscordLimitError). */
export async function createMessageSchedule(
  client: DBClient,
  guildId: string,
  input: MessageScheduleInput,
  now = new Date(),
): Promise<SavedMessageSchedule> {
  const nextRun = nextScheduleRun(input, now);
  if (!nextRun) return { refused: "in_the_past" };
  if (!(await isMessageOfServer(client, guildId, input.message_id))) return { refused: "message_gone" };

  const { data, error } = await client
    .from("discord_message_schedules")
    .insert({ guild_id: guildId, ...input, next_run_at: nextRun.toISOString() })
    .select()
    .single();
  if (error) throw error;
  return { schedule: data };
}

const hasOtherTiming = (current: DiscordMessageSchedule, next: DiscordMessageSchedule) =>
  current.every_minutes !== next.every_minutes ||
  current.timezone !== next.timezone ||
  Date.parse(current.next_run_at) !== Date.parse(next.next_run_at);

/**
 * Changes a schedule. Switched on again, or with another time, it starts at
 * its first moment from now on: what it missed isn't sent. With another
 * channel, the last post in the old one stays.
 */
export async function updateMessageSchedule(
  client: DBClient,
  guildId: string,
  id: string,
  patch: Partial<MessageScheduleInput>,
  now = new Date(),
): Promise<SavedMessageSchedule> {
  const current = await getMessageSchedule(client, guildId, id);
  if (!current) return { refused: "gone" };
  if (patch.message_id !== undefined && !(await isMessageOfServer(client, guildId, patch.message_id))) {
    return { refused: "message_gone" };
  }

  const next = { ...current, ...patch };
  const values: Schedules["Update"] = { ...patch };
  if ((next.enabled && !current.enabled) || hasOtherTiming(current, next)) {
    const nextRun = nextScheduleRun(next, now);
    if (!nextRun && next.enabled) return { refused: "in_the_past" };
    Object.assign(values, FINISHED, { next_run_at: nextRun?.toISOString() ?? next.next_run_at });
  }
  if (next.channel_id !== current.channel_id) values.last_message_ids = [];

  const { data, error } = await client
    .from("discord_message_schedules")
    .update(values)
    .eq("guild_id", guildId)
    .eq("id", id)
    .select()
    .maybeSingle();
  if (error) throw error;
  return data ? { schedule: data } : { refused: "gone" };
}

/** What it posted stays. */
export async function deleteMessageSchedule(client: DBClient, guildId: string, id: string): Promise<void> {
  const { error } = await client.from("discord_message_schedules").delete().eq("guild_id", guildId).eq("id", id);
  if (error) throw error;
  await clearProblems(client, { guildId, feature: "messages", subjectId: id });
}

// ---------------------------------------------------------------------------
// Sending them, for the bot
// ---------------------------------------------------------------------------

/** No run going on. */
const FINISHED = { claimed_at: null, attempts: 0, first_tried_at: null } as const;

/** After this, a post that keeps failing is given up: a message for 20:00 isn't one for 20:30. */
const GIVE_UP_AFTER_MS = 3 * 60_000;

/**
 * Takes the schedules that are due in servers that may post. Finish each with
 * finishScheduleRun(), failScheduleRun() or, while mayRetryScheduleRun() says
 * so, retryScheduleRun(). A claim that isn't finished comes back after a minute.
 */
export async function claimMessageSchedules(client: DBClient, limit = 20): Promise<DiscordMessageSchedule[]> {
  const { data, error } = await client.rpc("claim_discord_message_schedules", { p_limit: limit });
  if (error) throw error;
  return data;
}

export const mayRetryScheduleRun = (
  schedule: Pick<DiscordMessageSchedule, "first_tried_at">,
  now = new Date(),
): boolean =>
  schedule.first_tried_at === null || now.getTime() - Date.parse(schedule.first_tried_at) < GIVE_UP_AFTER_MS;

/** Ends the run of a claimed schedule. Not when somebody gave it another time since: then that stays. */
async function endRun(client: DBClient, schedule: DiscordMessageSchedule, values: Schedules["Update"]): Promise<void> {
  if (schedule.claimed_at === null) throw new Error("Only a claimed schedule has a run to end");
  const { error } = await client
    .from("discord_message_schedules")
    .update(values)
    .eq("id", schedule.id)
    .eq("claimed_at", schedule.claimed_at);
  if (error) throw error;
}

/** On to the next moment, or off when there is none. */
const nextRunOf = (schedule: DiscordMessageSchedule, now: Date): Schedules["Update"] => {
  const nextRun = nextScheduleRun(schedule, now);
  return { ...FINISHED, ...(nextRun ? { next_run_at: nextRun.toISOString() } : { enabled: false }) };
};

/** The message is up. `messageIds`: what is in the channel now, one message or more. */
export async function finishScheduleRun(
  client: DBClient,
  schedule: DiscordMessageSchedule,
  messageIds: string[],
  now = new Date(),
): Promise<void> {
  // First, and also for a schedule that changed since: these posts are there.
  const { error } = await client
    .from("discord_message_schedules")
    .update({ last_message_ids: messageIds, last_run_at: now.toISOString() })
    .eq("id", schedule.id)
    .eq("channel_id", schedule.channel_id);
  if (error) throw error;
  await endRun(client, schedule, { ...nextRunOf(schedule, now), failures: 0, last_error: null });
}

/** It didn't work this time: on to the next moment. `reason` is a short sentence of our own, for the dashboard. */
export async function failScheduleRun(
  client: DBClient,
  schedule: DiscordMessageSchedule,
  reason: string,
  now = new Date(),
): Promise<void> {
  await endRun(client, schedule, { ...nextRunOf(schedule, now), failures: schedule.failures + 1, last_error: reason });
}

/** Gives a claimed schedule back, to try again in the next round. */
export async function retryScheduleRun(client: DBClient, schedule: DiscordMessageSchedule): Promise<void> {
  await endRun(client, schedule, { claimed_at: null });
}
