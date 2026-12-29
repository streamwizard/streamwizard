import type { DiscordBuiltMessage } from "@repo/supabase/queries/discord/built-messages";
import type { DiscordMessageSchedule } from "@repo/supabase/queries/discord/servers/message-schedules";
import type { DiscordServerProblem } from "@repo/supabase/queries/discord/servers/problems";
import type { DiscordServerSettings } from "@repo/supabase/queries/discord/servers/settings";
import { problemTexts } from "@/lib/discord/problems";
import { waitsForRules } from "@/lib/discord/welcome/join-role";
import { type MessageStatus, messageStatus } from "./design";
import { describeMoment, describeTiming, type MessageTiming, placeOf, timingOf } from "./timing";

// What the list and the page of a message show of the rows in the database.

export interface MessageTime {
  id: string;
  timing: MessageTiming;
  channelId: string;
  enabled: boolean;
  deletePrevious: boolean;
  nextRunAt: string;
  /** Null: it never went out. */
  lastRunAt: string | null;
  problems: string[];
}

export interface MessageSummary {
  id: string;
  name: string;
  status: MessageStatus;
  /** Where it is in Discord, or where it goes when it is posted. */
  channelId: string | null;
  times: MessageTime[];
  /** New members get their role by a button under it. */
  givesRole: boolean;
}

export function timesOf(messageId: string, schedules: readonly DiscordMessageSchedule[], problems: readonly DiscordServerProblem[]): MessageTime[] {
  return schedules
    .filter((schedule) => schedule.message_id === messageId)
    .map((schedule) => ({
      id: schedule.id,
      timing: timingOf(schedule),
      channelId: schedule.channel_id,
      enabled: schedule.enabled,
      deletePrevious: schedule.delete_previous,
      nextRunAt: schedule.next_run_at,
      lastRunAt: schedule.last_run_at,
      problems: problemTexts(
        problems.filter((problem) => problem.subject_id === schedule.id),
        "messages",
      ),
    }));
}

type RulesSettings = Pick<DiscordServerSettings, "rules_message_id" | "join_role_after_rules">;

export const summaryOf = (row: DiscordBuiltMessage, times: MessageTime[], settings: RulesSettings): MessageSummary => ({
  id: row.id,
  name: row.name,
  status: messageStatus(row),
  channelId: row.channel_id ?? row.draft_channel_id,
  times,
  givesRole: row.id === settings.rules_message_id && waitsForRules(settings),
});

const onClock = (at: string, { timeZone }: MessageTiming): string => `${describeMoment(at, timeZone)}, ${placeOf(timeZone)} time`;

/** When it goes out next, or why it doesn't. */
export function describeNext({ enabled, timing, nextRunAt, lastRunAt, problems }: Omit<MessageTime, "id" | "channelId" | "deletePrevious">): string {
  if (enabled) return `Next one: ${onClock(nextRunAt, timing)}`;
  if (timing.everyMinutes !== null) return "Off";
  if (problems.length > 0) return "It didn't go out, so it's off";
  // A run from before it got this moment says nothing about this one.
  const wentOut = lastRunAt !== null && Date.parse(lastRunAt) >= Date.parse(nextRunAt);
  return wentOut ? `Went out ${onClock(lastRunAt, timing)}` : `Off. Set for ${onClock(nextRunAt, timing)}`;
}

/** One line for the list: the time that comes first, and how many more there are. Null when it doesn't go out by itself. */
export function describeTimes(times: readonly MessageTime[]): string | null {
  const [first, ...others] = times.filter((time) => time.enabled).sort((a, b) => Date.parse(a.nextRunAt) - Date.parse(b.nextRunAt));
  if (!first) return null;
  const more = others.length > 0 ? `, and ${others.length} more` : "";
  return first.timing.everyMinutes === null ? `Goes out ${onClock(first.nextRunAt, first.timing)}${more}` : `${describeTiming(first.timing)}${more}`;
}
