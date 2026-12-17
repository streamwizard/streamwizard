import { describe, expect, test } from "bun:test";
import { dueScheduleJobs } from "./tick";

const friday2005 = { schedule: { days: [5], time: "20:05", timeZone: "Europe/Amsterdam" } };
const trigger = (config: unknown, twitchUserId: string | null = "12345") => ({ workflowId: "w1", userId: "u1", twitchUserId, config });

describe("schedule tick", () => {
  test("a due schedule gets one event aimed at its workflow, on the owner's channel", () => {
    const jobs = dueScheduleJobs([trigger(friday2005)], new Date("2026-12-18T19:05:20Z"));
    expect(jobs).toHaveLength(1);
    expect(jobs[0]).toMatchObject({
      userId: "u1",
      event: { type: "schedule.time", provider: "streamwizard", id: "schedule-w1-202612181905", broadcasterId: "12345" },
    });
    expect(jobs[0]?.event.data).toEqual({ workflowId: "w1", weekday: "Friday", time: "20:05", date: "2026-12-18" });
  });

  test("not due, broken settings or no Twitch channel: nothing", () => {
    const now = new Date("2026-12-18T19:05:20Z");
    expect(dueScheduleJobs([trigger(friday2005)], new Date("2026-12-18T19:06:00Z"))).toEqual([]);
    expect(dueScheduleJobs([trigger({ schedule: { days: [], time: "x", timeZone: "UTC" } })], now)).toEqual([]);
    expect(dueScheduleJobs([trigger(friday2005, null)], now)).toEqual([]);
  });
});
