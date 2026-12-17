import type { ScheduleTrigger } from "@repo/supabase/queries/workflows/triggers";
import { flowSchedule } from "@repo/workflows/catalog/schedule";
import type { NeutralEventOf } from "@repo/workflows/events/types";
import { type EventJob, eventJobId } from "@repo/workflows/queues";
import { isScheduleDue, localClock, WEEKDAYS } from "@repo/workflows/schedule/schedule";

/**
 * The schedule tick: once a minute (a maintenance job scheduler, so one
 * replica runs it), every switched-on schedule due in that minute gets an
 * event aimed at its own workflow. The event id names the workflow and the
 * minute, so a tick that runs twice starts each workflow once.
 */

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
  listSchedules(): Promise<ScheduleTrigger[]>;
  queue(job: EventJob, jobId: string): Promise<void>;
};

/** Queues every schedule due at `now`. Returns how many were queued. */
export async function runScheduleTick(deps: ScheduleTickDeps, now: Date): Promise<number> {
  const jobs = dueScheduleJobs(await deps.listSchedules(), now);
  for (const job of jobs) await deps.queue(job, eventJobId(job.event));
  return jobs.length;
}
