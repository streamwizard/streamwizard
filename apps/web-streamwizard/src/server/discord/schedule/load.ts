import "server-only";

import { DiscordApi, DiscordApiError } from "@repo/discord-api";
import { reportError } from "@repo/sentry";
import { supabaseAdmin } from "@repo/supabase/next/admin";
import { listScheduleEvents } from "@repo/supabase/queries/discord/servers/schedule";
import { env } from "@/lib/env";

/** A stream that stands in Discord's events. */
export interface PlannedStream {
  eventId: string;
  startsAt: string;
  /** Null when Discord doesn't say what it is called. */
  name: string | null;
  /** The event in Discord. */
  url: string;
}

export interface ScheduleInDiscord {
  /** Soonest first. */
  streams: PlannedStream[];
  /** Coming streams whose event somebody deleted in Discord. Those stay away. */
  deleted: number;
  /** False: Discord didn't answer, so this is what we put there, not what is there now. */
  isChecked: boolean;
}

/** The names of all events of the server, by id. Null when Discord doesn't answer. */
async function readEventNames(guildId: string): Promise<Map<string, string> | null> {
  try {
    const events = await new DiscordApi({ guildId, botToken: env.DISCORD_BOT_TOKEN }).events.list();
    return new Map(events.map(({ id, name }) => [id, name]));
  } catch (error) {
    if (!(error instanceof DiscordApiError)) throw error;
    reportError(error, "discord.schedule-events", { guildId });
    return null;
  }
}

export async function loadSchedule(guildId: string, now = Date.now()): Promise<ScheduleInDiscord> {
  const coming = (await listScheduleEvents(supabaseAdmin, guildId)).filter((row) => Date.parse(row.starts_at) > now);
  const placed = coming.flatMap(({ state, discord_event_id, starts_at }) =>
    state === "ready" && discord_event_id ? [{ eventId: discord_event_id, startsAt: starts_at }] : [],
  );
  const names = placed.length > 0 ? await readEventNames(guildId) : new Map<string, string>();
  const there = placed.filter(({ eventId }) => !names || names.has(eventId));
  return {
    streams: there.map(({ eventId, startsAt }) => ({
      eventId,
      startsAt,
      name: names?.get(eventId) ?? null,
      url: `https://discord.com/events/${guildId}/${eventId}`,
    })),
    deleted: coming.filter(({ state }) => state === "gone").length + placed.length - there.length,
    isChecked: names !== null,
  };
}
