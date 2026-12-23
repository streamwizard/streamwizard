import { describe, expect, test } from "bun:test";
import type { EventJob } from "@repo/workflows/queues";
import { memoryStore } from "@/modules/limits/test-kit";
import { dueScheduleJobs, runScheduleTick } from "./tick";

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

describe("the minutes a restart took", () => {
  const at = (time: string) => new Date(`2026-12-18T${time}Z`);
  // One workflow per minute, so what started says which minutes were handled.
  const schedules = ["19:58", "19:59", "20:00", "20:01", "20:02", "20:03", "20:04", "20:05"].map((time) => ({
    workflowId: time,
    userId: "u1",
    twitchUserId: "12345",
    config: { schedule: { days: [5], time, timeZone: "UTC" } },
  }));

  function engine() {
    const started: unknown[] = [];
    let failOn: string | null = null;
    const deps = {
      store: memoryStore(),
      listSchedules: async () => schedules,
      queue: async ({ event }: EventJob) => {
        if (event.id.includes(failOn ?? "nothing")) throw new Error("Redis is away");
        started.push((event.data as { time: string }).time);
      },
    };
    return {
      started,
      failOn: (workflowId: string | null) => (failOn = workflowId),
      tick: (planned: string, ranAt = planned) => runScheduleTick(deps, at(planned), at(ranAt).getTime()),
    };
  }

  test("a schedule in the minute of a restart starts once", async () => {
    const { started, tick } = engine();
    await tick("20:00:00");
    // Down from 20:00:50. The tick of 20:01 is gone, and starting runs one right away.
    await tick("20:01:20");
    await tick("20:02:00");
    expect(started).toEqual(["20:00", "20:01", "20:02"]);
  });

  test("a restart that takes a few minutes skips none of them", async () => {
    const { started, tick } = engine();
    await tick("20:00:00");
    await tick("20:03:10");
    expect(started).toEqual(["20:00", "20:01", "20:02", "20:03"]);
  });

  test("a minute more than 5 minutes ago is skipped", async () => {
    const { started, tick } = engine();
    await tick("19:58:00");
    await tick("20:05:00");
    expect(started).toEqual(["19:58", "20:00", "20:01", "20:02", "20:03", "20:04", "20:05"]);
  });

  test("a tick that runs long after its minute starts nothing", async () => {
    const { started, tick } = engine();
    await tick("20:00:00", "20:06:00");
    expect(started).toEqual([]);
  });

  test("the first tick ever handles its own minute only", async () => {
    const { started, tick } = engine();
    await tick("20:03:30");
    expect(started).toEqual(["20:03"]);
  });

  test("a minute that failed is tried again by the next tick, and the ones before it aren't", async () => {
    const { started, tick, failOn } = engine();
    await tick("20:00:00");
    failOn("20:02");
    await expect(tick("20:02:00")).rejects.toThrow("Redis is away");
    failOn(null);
    await tick("20:03:00");
    expect(started).toEqual(["20:00", "20:01", "20:02", "20:03"]);
  });
});
