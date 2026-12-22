import { z } from "zod";
import { describeSchedule, ScheduleSchema } from "../schedule/schedule";
import { defineAction, type StepDef } from "./types";

/**
 * The channel's Twitch schedule. All three steps share the workflow_schedule
 * scope set (channel:manage:schedule).
 */

/** Create Channel Stream Schedule Segment: 30 minutes to 23 hours. */
export const SCHEDULE_SEGMENT_MINUTES = { min: 30, max: 1380 } as const;
/** How far ahead vacation mode can be set from a workflow. */
export const MAX_VACATION_DAYS = 90;

export const twitchScheduleStream = defineAction({
  type: "twitch.schedule_stream",
  kind: "action",
  skippedInTest: "Your schedule isn't changed in a test run.",
  provider: "twitch",
  category: "Schedule",
  label: "Add a stream to my schedule",
  icon: "calendar-plus",
  help: "Put a stream on your Twitch schedule, on the next of the days you pick. A one-off stream needs Twitch Affiliate or Partner; others can turn on Repeat every week.",
  config: z.object({
    when: ScheduleSchema,
    minutes: z.number().int().min(SCHEDULE_SEGMENT_MINUTES.min).max(SCHEDULE_SEGMENT_MINUTES.max).default(120),
    title: z.string().trim().max(400).default(""),
    category: z.string().trim().max(200).default(""),
    recurring: z.boolean().default(false),
  }),
  fields: [
    { key: "when", label: "On the next", input: "schedule" },
    { key: "minutes", label: "How long (minutes)", input: "number", min: SCHEDULE_SEGMENT_MINUTES.min, max: SCHEDULE_SEGMENT_MINUTES.max },
    { key: "title", label: "Title", input: "template", help: "Twitch keeps the first 140 characters." },
    { key: "category", label: "Category", input: "template", twitchLookup: "category", placeholder: "Just Chatting", advanced: true },
    { key: "recurring", label: "Repeat every week", input: "boolean", advanced: true },
  ],
  initialConfig: { when: { days: [1], time: "20:00", timeZone: "UTC" }, minutes: 120, recurring: false },
  outputs: [
    { key: "startsAt", label: "Starts at", type: "string" },
    { key: "segmentId", label: "Schedule entry id", type: "string", hidden: true },
  ],
  requires: { scopes: ["channel:manage:schedule"] },
  summary: (c) => `Schedule: next ${describeSchedule(c.when)}`,
});

export const twitchCancelScheduled = defineAction({
  type: "twitch.cancel_scheduled_stream",
  kind: "action",
  skippedInTest: "Your schedule isn't changed in a test run.",
  provider: "twitch",
  category: "Schedule",
  label: "Cancel a scheduled stream",
  icon: "calendar-x",
  help: "Cancel the next stream on your Twitch schedule, or the next one whose title has some text. For a weekly one, only that week is canceled.",
  config: z.object({ titleHas: z.string().trim().max(200).default("") }),
  fields: [{ key: "titleHas", label: "Only one whose title has", input: "template", advanced: true, help: "Leave empty for the very next stream." }],
  outputs: [{ key: "startsAt", label: "Canceled stream's start", type: "string" }],
  requires: { scopes: ["channel:manage:schedule"] },
  summary: (c) => (c.titleHas ? `Cancel the next "${c.titleHas}" stream` : "Cancel my next scheduled stream"),
});

export const twitchVacation = defineAction({
  type: "twitch.vacation",
  kind: "action",
  skippedInTest: "Vacation mode isn't changed in a test run.",
  provider: "twitch",
  category: "Schedule",
  label: "Vacation mode",
  icon: "palmtree",
  help: "Turn vacation mode on your Twitch schedule on (starting today or later, for the days you set) or off.",
  config: z.object({
    state: z.enum(["on", "off"]).default("on"),
    startInDays: z.number().int().min(0).max(MAX_VACATION_DAYS).default(0),
    days: z.number().int().min(1).max(MAX_VACATION_DAYS).default(7),
  }),
  fields: [
    {
      key: "state",
      label: "On or off",
      input: "select",
      options: [
        { value: "on", label: "Turn on" },
        { value: "off", label: "Turn off" },
      ],
    },
    { key: "startInDays", label: "Starting in (days)", input: "number", min: 0, max: MAX_VACATION_DAYS, help: "0 starts now.", showWhen: { key: "state", in: ["on"] } },
    { key: "days", label: "For how many days", input: "number", min: 1, max: MAX_VACATION_DAYS, showWhen: { key: "state", in: ["on"] } },
  ],
  initialConfig: { state: "on", startInDays: 0, days: 7 },
  requires: { scopes: ["channel:manage:schedule"] },
  summary: (c) => (c.state === "on" ? `Vacation for ${c.days} days` : "Vacation mode off"),
});

export const TWITCH_SCHEDULE_STEPS: readonly StepDef[] = [twitchScheduleStream, twitchCancelScheduled, twitchVacation];
