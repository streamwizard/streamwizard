import type { ScheduleTrigger } from "@repo/supabase/queries/workflows/triggers";
import { flowSchedule } from "@repo/workflows/catalog/schedule";
import type { NeutralEventOf } from "@repo/workflows/events/types";
import { type EventJob, eventJobId } from "@repo/workflows/queues";
import { isScheduleDue, localClock, WEEKDAYS } from "@repo/workflows/schedule/schedule";
import type { CounterStore } from "@/modules/limits/rate";

/**
 * The schedule tick: once a minute (a maintenance job scheduler, so one
 * replica runs it), every switched-on schedule due in that minute gets an
 * event aimed at its own workflow. The event id names the workflow and the
 * minute, so a tick that runs twice starts each workflow once.
 *
 * The last minute that was handled is kept in Redis, and a tick starts at the
 * one after it. So the minutes in which the engine restarted are handled too.
 */

const MINUTE_MS = 60_000;
/** A schedule that starts later than this is worse than one that is skipped. */
const MISSED_AFTER_MS = 5 * MINUTE_MS;
const LAST_MINUTE_KEY = "wf:schedule:last-minute";

/** "202612181905": the UTC minute, for the event id. */
function minuteKey(now: Date): string {
  return now.toISOString().slice(0, 16).replace(/\D/g, "");
}

export function dueScheduleJobs(triggers: readonly ScheduleTrigger[], now: Date): EventJob[] {
  return triggers.flatMap((trigger) => {
    // Twitch steps act on the owner's channel; without one linked there's nothing to run them on.
    if (!trigger.twitchUserId) return [];
    const parsed = flowSchedule.config.safeParse(trigger.config);
    if (!parsed.success || !isScheduleDue(parsed.data.schedule, now)) return [];
    const clock = localClock(now, parsed.data.schedule.timeZone);
    const event: NeutralEventOf<"schedule.time"> = {
      type: "schedule.time",
      provider: "streamwizard",
      id: `schedule-${trigger.workflowId}-${minuteKey(now)}`,
      broadcasterId: trigger.twitchUserId,
      occurredAt: now.toISOString(),
      data: { workflowId: trigger.workflowId, weekday: WEEKDAYS[clock.weekday] ?? "", time: clock.time, date: clock.date },
    };
    return [{ event, userId: trigger.userId, chainDepth: 0, test: false }];
  });
}

export type ScheduleTickDeps = {
  store: Pick<CounterStore, "get" | "set">;
  listSchedules(): Promise<ScheduleTrigger[]>;
  queue(job: EventJob, jobId: string): Promise<void>;
};

/** The minutes a tick handles: after `last` (its own only, when nothing is known) up to its own, without the ones that are too long ago. */
export function minutesToHandle(planned: Date, last: Date | null, now: number): Date[] {
  const own = Math.floor(planned.getTime() / MINUTE_MS);
  const oldest = Math.ceil((now - MISSED_AFTER_MS) / MINUTE_MS);
  const first = Math.max(last ? Math.floor(last.getTime() / MINUTE_MS) + 1 : own, oldest);
  return Array.from({ length: Math.max(0, own - first + 1) }, (_, i) => new Date((first + i) * MINUTE_MS));
}

/** Queues every schedule due in the minute the tick was planned for, and in the minutes no tick got to. */
export async function runScheduleTick(deps: ScheduleTickDeps, planned: Date, now: number = Date.now()): Promise<void> {
  const last = await deps.store.get(LAST_MINUTE_KEY);
  const minutes = minutesToHandle(planned, last === null ? null : new Date(last), now);
  if (minutes.length === 0) return;
  const schedules = await deps.listSchedules();
  for (const minute of minutes) {
    for (const job of dueScheduleJobs(schedules, minute)) await deps.queue(job, eventJobId(job.event));
    await deps.store.set(LAST_MINUTE_KEY, minute.toISOString());
  }
}
