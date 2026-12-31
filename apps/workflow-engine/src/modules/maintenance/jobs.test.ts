import { describe, expect, mock, test } from "bun:test";

const reported: string[] = [];
const realSentry = await import("@repo/sentry");
mock.module("@repo/sentry", () => ({ ...realSentry, reportError: (error: Error) => void reported.push(error.message) }));
const { plannedTime, runCleanUps, runRetention, scheduleMaintenance } = await import("./jobs");

describe("runRetention", () => {
  test("keeps deleting in batches until a short batch", async () => {
    const batches = [5000, 5000, 12];
    const calls: number[] = [];
    const total = await runRetention({
      purgeExpiredRuns: async (limit) => {
        calls.push(limit);
        return batches.shift() ?? 0;
      },

    });
    expect(total).toBe(10_012);
    expect(calls).toEqual([5000, 5000, 5000]);
  });

  test("stops after the batch cap", async () => {
    let calls = 0;
    await runRetention({ purgeExpiredRuns: async () => (calls++, 5000)});
    expect(calls).toBe(50);
  });
});

test("a clean-up that fails doesn't stop the others, and fails the job", async () => {
  const ran: string[] = [];
  const cleanUp = (name: string, fails: boolean) => async () => {
    ran.push(name);
    if (fails) throw new Error(`${name} failed`);
    return 0;
  };
  const run = runCleanUps({ purgeExpiredRuns: cleanUp("runs", true), pruneRevisions: cleanUp("versions", true), purgeState: cleanUp("saved values", false) });
  await expect(run).rejects.toThrow("runs failed");
  expect(ran).toEqual(["runs", "versions", "saved values"]);
  // The worker reports the first one, which it gets.
  expect(reported).toEqual(["versions failed"]);
});

test("starting plans every job and runs the schedule tick once right away", async () => {
  const calls: string[] = [];
  await scheduleMaintenance({
    upsertJobScheduler: async (id: string) => void calls.push(id),
    add: async (name: string) => void calls.push(`now: ${name}`),
  } as never);
  expect(calls).toEqual(["workflow-retention", "workflow-orphans", "workflow-plan-limits", "workflow-schedule-tick", "workflow-timer-tick", "workflow-queue-tick", "now: schedule"]);
});

describe("plannedTime", () => {
  const at = (time: string) => Date.parse(`2026-12-21T${time}Z`);

  test("a scheduler's job counts as the minute it was planned for, not the one it was made in", () => {
    // Made by the 19:59 tick, a moment after that one started.
    const job = { timestamp: at("19:59:00.085"), opts: { delay: 59_915, prevMillis: at("20:00:00.000") } };
    expect(plannedTime(job).toISOString()).toBe("2026-12-21T20:00:00.000Z");
  });

  test("a job without a scheduler's planned time uses when it was added plus its delay", () => {
    expect(plannedTime({ timestamp: at("19:59:30.000"), opts: { delay: 30_000 } }).toISOString()).toBe("2026-12-21T20:00:00.000Z");
    expect(plannedTime({ timestamp: at("20:00:00.000"), opts: {} }).toISOString()).toBe("2026-12-21T20:00:00.000Z");
  });
});
