import { z } from "zod";
import { describeSchedule, ScheduleSchema, WEEKDAY_OPTIONS, WEEKDAYS } from "../schedule/schedule";
import { defineTrigger, type StepDef } from "./types";

/**
 * "On a schedule": runs at a set time on the days picked, by the streamer's
 * own clock. The engine's schedule tick starts it (modules/schedules); no
 * platform is involved, so the event's provider is "streamwizard".
 */

export const flowSchedule = defineTrigger({
  type: "flow.schedule",
  kind: "trigger",
  provider: "flow",
  category: "Time",
  event: "schedule.time",
  label: "On a schedule",
  icon: "calendar-clock",
  help: "Runs at a set time on the days you pick, in your timezone. Live or not.",
  config: z.object({ schedule: ScheduleSchema }),
  fields: [{ key: "schedule", label: "When", input: "schedule" }],
  initialConfig: { schedule: { days: [1, 2, 3, 4, 5], time: "20:00", timeZone: "UTC" } },
  outputs: [
    { key: "weekday", label: "Day of the week", type: "string", options: WEEKDAY_OPTIONS },
    { key: "time", label: "Scheduled time", type: "string", format: "time" },
    { key: "date", label: "Date", type: "string" },
    { key: "workflowId", label: "Workflow id", type: "string", hidden: true },
  ],
  sample: {
    type: "schedule.time",
    provider: "streamwizard",
    id: "sample",
    broadcasterId: "12345",
    occurredAt: "2026-12-18T19:00:00.000Z",
    data: { workflowId: "sample", weekday: WEEKDAYS[5], time: "20:00", date: "2026-12-18" },
  },
  summary: (c) => describeSchedule(c.schedule),
});

export const SCHEDULE_STEPS: readonly StepDef[] = [flowSchedule];
