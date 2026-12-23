import { afterEach, describe, expect, setSystemTime, test } from "bun:test";
import { readDefinition } from "@repo/workflows/definition/migrate";
import { StepError } from "@/modules/steps/types";
import { harness, job, keptResults } from "./test-kit";

/* A step whose job runs again, or that is told to wait. */

const NOW = Date.parse("2026-12-17T20:00:00Z");
const wait = (seconds: number) => ({ retryAt: new Date(NOW + seconds * 1000), reason: "Discord asked us to wait before posting." });

afterEach(() => {
  setSystemTime();
});

describe("a step that is told to wait", () => {
  test("is skipped after a few tries, and the run goes on", async () => {
    const h = harness({ result: async () => wait(60) });
    await h.executor.run(job("act", 2), false);
    while (h.queued.at(-1)?.job.nodeId === "act") await h.executor.run(h.queued.at(-1)!.job, false);
    expect(h.logs.map((line) => line.outcome)).toEqual(["rescheduled", "rescheduled", "rescheduled", "skipped"]);
    expect(h.logs.at(-1)?.message).toBe("Discord asked us to wait before posting. We gave up after 4 tries.");
    expect(h.queued.at(-1)?.job.nodeId).toBe("wait");
  });

  test("for too long is skipped at once: it would come too late", async () => {
    const h = harness({ result: async () => wait(900) });
    await h.executor.run(job("act", 2), false);
    expect(h.logs).toEqual([{ seq: 2, nodeId: "act", outcome: "skipped", message: "Discord asked us to wait before posting. That takes too long, so we skipped it." }]);
    expect(h.queued[0]?.job.nodeId).toBe("wait");
  });

  test("keeps the same key every time, so a lost answer isn't forgotten", async () => {
    const keys: string[] = [];
    const h = harness({ result: async ({ ctx }) => (keys.push(ctx.idempotencyKey), wait(60)) });
    await h.executor.run(job("act", 2), false);
    await h.executor.run(h.queued.at(-1)!.job, false);
    await h.executor.run(job("act", 9), false);
    expect(keys[1]).toBe(keys[0] as string);
    expect(keys[2]).not.toBe(keys[0] as string);
  });
});

describe("a job that runs again", () => {
  test("a step's own failure ends the run after 4 tries, though the queue would go on for longer", async () => {
    const h = harness({ result: async () => { throw new StepError("Posting to Discord failed.", true); } });
    await expect(h.executor.run(job("act", 2), false, 3)).rejects.toThrow("Posting to Discord failed.");
    expect(await h.executor.run(job("act", 2), false, 4)).toMatchObject({ kind: "finished", status: "failed" });
    // The database being away isn't the step's own failure.
    const away = harness({ failFirstLog: true });
    await expect(away.executor.run(job("act", 2), false, 5)).rejects.toThrow("db blip");
  });

  test("a refused step isn't done again when writing its line failed", async () => {
    let calls = 0;
    const h = harness({
      stepResults: keptResults(),
      failFirstLog: true,
      result: async () => {
        calls++;
        throw new StepError("Couldn't reach your Cloud OBS.", false);
      },
    });
    await expect(h.executor.run(job("act", 2), false)).rejects.toThrow("db blip");
    expect(await h.executor.run(job("act", 2), false)).toMatchObject({ status: "failed", error: "Couldn't reach your Cloud OBS." });
    expect(calls).toBe(1);
  });

  test("a check on the time goes the same way, also when the time has passed by then", async () => {
    const late = readDefinition({
      schemaVersion: 1,
      timeZone: "UTC",
      nodes: [
        { id: "t", type: "twitch.raid", config: {} },
        { id: "c", type: "flow.condition", config: { when: { field: "global.time", op: "eq", value: "20:00" } } },
        { id: "yes", type: "flow.end", config: {} },
        { id: "no", type: "flow.end", config: {} },
      ],
      edges: [
        { from: "t", to: "c", kind: "next" },
        { from: "c", to: "yes", kind: "yes" },
        { from: "c", to: "no", kind: "no" },
      ],
    });
    const h = harness({ definition: late, stepResults: keptResults(), failFirstLog: true });
    setSystemTime(new Date(NOW));
    await expect(h.executor.run(job("c", 1), false)).rejects.toThrow("db blip");
    setSystemTime(new Date(NOW + 60_000));
    await h.executor.run(job("c", 1), false);
    expect(h.logs[0]?.message).toBe("Condition met: Yes");
    expect(h.queued[0]?.job.nodeId).toBe("yes");
  });
});
