import {
  DiscordApi,
  DiscordApiError,
  DiscordErrorCode,
  DiscordEventStatus,
  DiscordRefusedError,
  type DiscordScheduledEvent,
  DiscordUnknownEventError,
} from "@repo/discord-api";
import { supabase } from "@repo/supabase";
import {
  claimStaleScheduleEvent,
  deleteScheduleEvent,
  type DiscordScheduleEvent,
  listScheduleEvents,
  markScheduleEventGone,
  openScheduleEvent,
  saveScheduleEvent,
} from "@repo/supabase/queries/discord/servers/schedule";
import { botUserId } from "@/modules/discord-servers/bot-user";
import { type PlannedEvent, TWITCH_CHANNEL_URL } from "@/modules/discord-servers/schedule/planned-events";

// The events of one server, made the same as the Twitch schedule. A row is
// there before its event, so two processes never make the same one, and an
// event without an answer from Discord is found again.

/** The most events we have in one server. Discord allows 100, those of others included. */
export const MAX_EVENTS = 25;
/** A request takes 10 seconds at most, so a row that is 'creating' for longer than this was left behind. */
const LEFT_BEHIND_AFTER_MS = 2 * 60_000;
/** Discord takes no start in the past, and a request takes a moment. */
const TOO_SOON_MS = 60_000;
/** After this many events that failed, the rest of the server waits for the next pass. */
const MAX_FAILURES = 3;
const REASON = "Twitch schedule";
/** In place of a fingerprint, on the row of an event that we are about to delete. */
const TO_BE_DELETED = "deleting";

/** The server holds as many events as Discord allows. */
export const isServerFull = (error: unknown): boolean =>
  error instanceof DiscordRefusedError && error.code === DiscordErrorCode.MaxScheduledEvents;

/**
 * Makes, changes and deletes our events in a server until they are `planned`;
 * an empty list takes them all away. Events that have started are left alone,
 * and one that somebody deleted in Discord isn't made again. Throws the error
 * that stopped it, or the first of single events that failed. True when all of
 * it was done, false when `signal` stopped it.
 */
export async function syncServerEvents(
  guildId: string,
  planned: readonly PlannedEvent[],
  signal: AbortSignal,
): Promise<boolean> {
  const now = Date.now();
  // By the clock of this moment: a pass can take a while, and an event that starts meanwhile stays.
  const isUpcoming = (row: DiscordScheduleEvent) => Date.parse(row.starts_at) > Date.now();
  // Before Discord's own list: an event that a row knows of is then in that
  // list, unless somebody deleted it.
  const rows = new Map((await listScheduleEvents(supabase, guildId)).map((row) => [row.twitch_segment_id, row]));
  if (planned.length === 0 && ![...rows.values()].some((row) => isUpcoming(row) && row.state !== "gone")) return true;

  const { events } = new DiscordApi({ guildId });
  const inDiscord = new Map((await events.list()).map((event) => [event.id, event]));
  // An event starts when Discord says so: a change can have gone through without an answer.
  for (const row of rows.values()) {
    const event = inDiscord.get(row.discord_event_id ?? "");
    if (event) row.starts_at = event.scheduled_start_time;
  }

  for (const row of [...rows.values()].filter((row) => isUpcoming(row) && row.state !== "gone")) {
    const seen = row.state === "creating" ? await recover(row, [...rows.values()], [...inDiscord.values()]) : row;
    if (seen?.state === "ready" && !inDiscord.has(seen.discord_event_id ?? "")) {
      if (seen.fingerprint === TO_BE_DELETED) {
        await deleteScheduleEvent(supabase, row);
        rows.delete(row.twitch_segment_id);
      } else {
        await markScheduleEventGone(supabase, row);
        rows.set(row.twitch_segment_id, { ...seen, state: "gone" });
      }
    } else if (seen) rows.set(row.twitch_segment_id, seen);
    else rows.delete(row.twitch_segment_id);
  }

  const failures: unknown[] = [];
  /** One event that Discord won't take, or doesn't answer about, doesn't hold up the others. */
  async function forEach<T>(items: readonly T[], work: (item: T) => Promise<unknown>): Promise<void> {
    for (const item of items) {
      if (signal.aborted) return;
      try {
        await work(item);
      } catch (error) {
        const isAboutThisOne =
          error instanceof DiscordApiError && (error.kind === "unavailable" || error.kind === "refused");
        if (!isAboutThisOne || isServerFull(error)) throw error;
        failures.push(error);
        if (failures.length === MAX_FAILURES) throw failures[0];
      }
    }
  }

  /** Our event of a row that can still change: it is in Discord and hasn't started. */
  const openEvent = (row: DiscordScheduleEvent | undefined): string | null => {
    const event = row?.state === "ready" && isUpcoming(row) ? inDiscord.get(row.discord_event_id ?? "") : undefined;
    return event?.status === DiscordEventStatus.Scheduled ? event.id : null;
  };

  // Canceled, moved out of sight or no longer on Twitch.
  const plannedIds = new Set(planned.map(({ segmentId }) => segmentId));
  await forEach(
    [...rows.values()].filter((row) => !plannedIds.has(row.twitch_segment_id)),
    async (row) => {
      const eventId = openEvent(row);
      if (!eventId) return;
      // First, so an event that is gone later was deleted by us and not by somebody in Discord.
      await saveScheduleEvent(supabase, row, {
        discordEventId: eventId,
        startsAt: row.starts_at,
        fingerprint: TO_BE_DELETED,
      });
      await events.delete(eventId, REASON);
      await deleteScheduleEvent(supabase, row);
      rows.delete(row.twitch_segment_id);
    },
  );

  const inTime = planned.filter(({ startsAt }) => Date.parse(startsAt) - now > TOO_SOON_MS);
  await forEach(inTime, async ({ segmentId, startsAt, fingerprint, event }) => {
    const row = rows.get(segmentId);
    const eventId = openEvent(row);
    if (!row || !eventId || row.fingerprint === fingerprint) return;
    try {
      await events.edit(eventId, { ...event, reason: REASON });
    } catch (error) {
      if (!isOver(error)) throw error;
      await markScheduleEventGone(supabase, row);
      rows.set(segmentId, { ...row, state: "gone" });
      return;
    }
    await saveScheduleEvent(supabase, row, { discordEventId: eventId, startsAt, fingerprint });
  });

  // A row whose time has passed is of a stream that was moved: its event ran,
  // so the new time gets one of its own. In the next pass: a process that still
  // sees the old row would take away the new one.
  for (const { segmentId } of inTime) {
    const row = rows.get(segmentId);
    if (row && row.state !== "gone" && !isUpcoming(row)) await deleteScheduleEvent(supabase, row);
  }

  const held = [...rows.values()].filter((row) => isUpcoming(row) && row.state !== "gone").length;
  const missing = inTime.filter(({ segmentId }) => !rows.has(segmentId));
  await forEach(missing.slice(0, Math.max(0, MAX_EVENTS - held)), (plan) => makeEvent(events, guildId, plan));

  if (failures.length > 0) throw failures[0];
  return !signal.aborted;
}

async function makeEvent(
  events: DiscordApi["events"],
  guildId: string,
  { segmentId, startsAt, fingerprint, event }: PlannedEvent,
): Promise<void> {
  const row = await openScheduleEvent(supabase, { guild_id: guildId, twitch_segment_id: segmentId }, startsAt);
  if (!row) return; // the other process is making it
  let made: DiscordScheduledEvent;
  try {
    made = await events.create({ ...event, reason: REASON });
  } catch (error) {
    // Discord said no, so there is no event. Without an answer there may be
    // one: then the row stays and the next pass looks for it.
    if (error instanceof DiscordApiError && error.kind !== "unavailable") await deleteScheduleEvent(supabase, row);
    throw error;
  }
  await saveScheduleEvent(supabase, row, { discordEventId: made.id, startsAt, fingerprint });
}

/**
 * A row that says 'creating': as it is while somebody works on it. Left behind,
 * it gets the event that was made for it, or goes when there is none (null).
 */
async function recover(
  row: DiscordScheduleEvent,
  rows: readonly DiscordScheduleEvent[],
  inDiscord: readonly DiscordScheduledEvent[],
): Promise<DiscordScheduleEvent | null> {
  if (!(await claimStaleScheduleEvent(supabase, row, new Date(Date.now() - LEFT_BEHIND_AFTER_MS)))) return row;

  const known = new Set(rows.map((other) => other.discord_event_id));
  const bot = botUserId();
  const event = inDiscord.find(
    ({ id, creator_id, scheduled_start_time, entity_metadata }) =>
      !known.has(id) &&
      creator_id === bot &&
      Date.parse(scheduled_start_time) === Date.parse(row.starts_at) &&
      entity_metadata?.location?.startsWith(TWITCH_CHANNEL_URL),
  );
  if (!event) {
    await deleteScheduleEvent(supabase, row);
    return null;
  }
  // No fingerprint: what is in the event is written again.
  const found = { discordEventId: event.id, startsAt: row.starts_at, fingerprint: "" };
  await saveScheduleEvent(supabase, row, found);
  return { ...row, state: "ready", discord_event_id: event.id, fingerprint: "" };
}

/** Deleted, ended or canceled by somebody while we were looking. */
const isOver = (error: unknown): boolean =>
  error instanceof DiscordUnknownEventError ||
  (error instanceof DiscordRefusedError && error.code === DiscordErrorCode.EventIsOver);
