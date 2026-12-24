import { createHash } from "node:crypto";
import type { DiscordEventInput } from "@repo/discord-api";
import type { ScheduleSegment, UpcomingSchedule } from "@repo/twitch-api";

/** How far ahead a stream gets its event. Weekly streams repeat without end. */
export const DAYS_AHEAD = 14;

export const TWITCH_CHANNEL_URL = "https://twitch.tv/";
/** Discord's longest event name. Twitch takes 140. */
const NAME_MAX = 100;
/** Discord wants an end, and a streamer can leave it out. */
const LENGTH_WITHOUT_END_MS = 2 * 60 * 60_000;

/** A stream on the Twitch schedule as an event in Discord. */
export interface PlannedEvent {
  segmentId: string;
  /** In UTC, whatever time zone Twitch wrote it in. */
  startsAt: string;
  event: DiscordEventInput;
  /** Changes when anything in the event does. */
  fingerprint: string;
}

/**
 * The streams that still have to start and are going to happen, soonest first.
 * Not the canceled ones, nor those that start during the streamer's vacation.
 */
export function plannedEvents({ segments, vacation }: UpcomingSchedule, login: string, now: Date): PlannedEvent[] {
  const isPlanned = ({ start_time, canceled_until }: ScheduleSegment) => {
    const start = Date.parse(start_time);
    const isInVacation = vacation && start >= Date.parse(vacation.start_time) && start < Date.parse(vacation.end_time);
    return start > now.getTime() && !canceled_until && !isInVacation;
  };
  return segments
    .filter(isPlanned)
    .map((segment) => planEvent(segment, login))
    .sort((a, b) => Date.parse(a.startsAt) - Date.parse(b.startsAt));
}

function planEvent({ id, start_time, end_time, title, category }: ScheduleSegment, login: string): PlannedEvent {
  const start = Date.parse(start_time);
  const end = end_time ? Date.parse(end_time) : 0;
  const event: DiscordEventInput = {
    name: eventName(title, category?.name),
    description: category?.name ? `Category: ${category.name}` : null,
    location: `${TWITCH_CHANNEL_URL}${login}`,
    scheduled_start_time: new Date(start).toISOString(),
    scheduled_end_time: new Date(end > start ? end : start + LENGTH_WITHOUT_END_MS).toISOString(),
  };
  return {
    segmentId: id,
    startsAt: event.scheduled_start_time,
    event,
    fingerprint: createHash("sha256").update(JSON.stringify(Object.entries(event))).digest("hex"),
  };
}

function eventName(title: string | null, category: string | undefined): string {
  const name = [title, category].map((text) => text?.replace(/\s+/g, " ").trim() ?? "").find(isVisible) ?? "Live on Twitch";
  if (name.length <= NAME_MAX) return name;
  // Without the first half of an emoji that was cut in two.
  return `${name.slice(0, NAME_MAX - 1).replace(/[\ud800-\udbff]$/, "").trimEnd()}…`;
}

/** Discord refuses a name of only spaces and characters that show nothing. */
const isVisible = (text: string) => /[^\p{C}\p{Z}]/u.test(text);
