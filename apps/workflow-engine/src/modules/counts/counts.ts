import { createEventCounter } from "@repo/posthog/event-counter";
import { type EventMap, trackServer } from "@repo/posthog/server";

/**
 * Counts real runs for product analytics: how they ended, which steps ran, and
 * which runs never started. Added up per five minutes, because a chat trigger
 * in a busy channel fires all the time. Test runs aren't counted. Only ids and
 * our own step types: nothing from the event, a step's settings or its result.
 */

type CountedEvent = "workflow_ran" | "workflow_steps_ran" | "workflow_run_skipped";
type Counted = { [E in CountedEvent]: { userId: string; event: E; properties: Omit<EventMap[E], "count"> } }[CountedEvent];

/** The run a count is about. A step job is one too. */
type CountedRun = { userId: string; workflowId: string; trigger: string; test: boolean };

export type SkippedRunReason = EventMap["workflow_run_skipped"]["reason"];

export function createRunCounts(options: { track?: (counted: Counted & { count: number }) => void; now?: () => number } = {}) {
  const track =
    options.track ?? (({ userId, event, properties, count }: Counted & { count: number }) => trackServer(userId, event, { ...properties, count }));
  const counter = createEventCounter<Counted>({ send: track, now: options.now });

  const record = (run: CountedRun, counted: Omit<Counted, "userId">) => {
    if (!run.test) counter.record({ userId: run.userId, ...counted } as Counted);
  };

  return {
    ran(run: CountedRun, outcome: EventMap["workflow_ran"]["outcome"]): void {
      record(run, { event: "workflow_ran", properties: { workflow_id: run.workflowId, trigger: run.trigger, outcome } });
    },
    step(run: CountedRun, stepType: string, outcome: EventMap["workflow_steps_ran"]["outcome"]): void {
      record(run, { event: "workflow_steps_ran", properties: { step_type: stepType, outcome } });
    },
    skipped(run: CountedRun, reason: SkippedRunReason): void {
      record(run, { event: "workflow_run_skipped", properties: { workflow_id: run.workflowId, trigger: run.trigger, reason } });
    },
    start: counter.start,
    flush: counter.flush,
  };
}

export type RunCounts = Pick<ReturnType<typeof createRunCounts>, "ran" | "step" | "skipped">;
