import { describe, expect, test } from "bun:test";
import { readDefinition } from "@repo/workflows/definition/migrate";
import { harness, IDS, job } from "@/modules/runs/test-kit";
import { StepError } from "@/modules/steps/types";
import { createRunCounts } from "./counts";

const RUN = { userId: IDS.user, workflowId: IDS.workflow, trigger: "twitch.raid", test: false };

describe("run counts", () => {
  test("adds up what is the same, per account, and sends ids and our own names only", async () => {
    const sent: unknown[] = [];
    const counts = createRunCounts({ track: (counted) => void sent.push(counted) });
    // A step job carries the event and earlier results; none of that may get out.
    const raid = job("act");
    counts.ran(raid, "succeeded");
    counts.ran(raid, "succeeded");
    counts.ran(raid, "failed");
    counts.step(raid, "twitch.send_chat", "ok");
    counts.step({ ...raid, userId: "another" }, "twitch.send_chat", "ok");
    counts.skipped(RUN, "rate_limited");
    await counts.flush(true);
    expect(sent).toEqual([
      { userId: IDS.user, event: "workflow_ran", properties: { workflow_id: IDS.workflow, trigger: "twitch.raid", outcome: "succeeded" }, count: 2 },
      { userId: IDS.user, event: "workflow_ran", properties: { workflow_id: IDS.workflow, trigger: "twitch.raid", outcome: "failed" }, count: 1 },
      { userId: IDS.user, event: "workflow_steps_ran", properties: { step_type: "twitch.send_chat", outcome: "ok" }, count: 1 },
      { userId: "another", event: "workflow_steps_ran", properties: { step_type: "twitch.send_chat", outcome: "ok" }, count: 1 },
      { userId: IDS.user, event: "workflow_run_skipped", properties: { workflow_id: IDS.workflow, trigger: "twitch.raid", reason: "rate_limited" }, count: 1 },
    ]);
  });

  test("leaves test runs out", async () => {
    const sent: unknown[] = [];
    const counts = createRunCounts({ track: (counted) => void sent.push(counted) });
    counts.ran({ ...RUN, test: true }, "succeeded");
    counts.step({ ...RUN, test: true }, "flow.wait", "ok");
    counts.skipped({ ...RUN, test: true }, "too_late");
    await counts.flush(true);
    expect(sent).toEqual([]);
  });
});

describe("what the executor counts", () => {
  test("each step, and the run when it ends; End is no step", async () => {
    const h = harness();
    await h.executor.run(job("act", 2), false);
    expect(h.counted).toEqual(["step flow.noop ok"]);
    await h.executor.run(job("end", 3), false);
    expect(h.counted).toEqual(["step flow.noop ok", "ran succeeded"]);
  });

  test("a failed step and its run, a skipped step, and a run that was switched off", async () => {
    const failed = harness({ result: async () => { throw new StepError("Refused.", false); } });
    await failed.executor.run(job("act", 2), false);
    expect(failed.counted).toEqual(["step flow.noop failed", "ran failed"]);
    const skipped = harness({ result: async () => ({ skip: "Not now." }) });
    await skipped.executor.run(job("act", 2), false);
    expect(skipped.counted).toEqual(["step flow.noop skipped"]);
    const off = harness({ enabled: false });
    await off.executor.run(job("act", 2), false);
    expect(off.counted).toEqual(["ran cancelled"]);
  });

  test("a step that is put off counts once, when it is done", async () => {
    let calls = 0;
    const h = harness({ result: async () => (++calls < 3 ? { retryAt: new Date("2026-12-17T20:01:00Z"), reason: "cooldown" } : { ok: true }) });
    await h.executor.run(job("act", 2), false);
    while (h.queued.at(-1)?.job.nodeId === "act") await h.executor.run(h.queued.at(-1)!.job, false);
    expect(calls).toBe(3);
    expect(h.counted).toEqual(["step flow.noop ok"]);
  });

  test("a job that breaks and runs again counts once", async () => {
    const h = harness({ failFirstLog: true });
    await expect(h.executor.run(job("act", 2), false)).rejects.toThrow("db blip");
    expect(h.counted).toEqual([]);
    await h.executor.run(job("act", 2), false);
    expect(h.counted).toEqual(["step flow.noop ok"]);
  });

  test("Wait for something counts when the wait is over, not when it starts", async () => {
    const definition = readDefinition({
      schemaVersion: 1,
      nodes: [
        { id: "t", type: "twitch.raid", config: {} },
        { id: "wf", type: "flow.wait_for", config: { event: "stream.follow", who: "anyone", command: "", seconds: 300 } },
      ],
      edges: [{ from: "t", to: "wf", kind: "next" }],
    });
    const h = harness({ definition });
    await h.executor.run(job("wf", 1), false);
    expect(h.counted).toEqual([]);
    await h.executor.run(h.queued[0]!.job, false);
    expect(h.counted).toEqual(["step flow.wait_for ok", "ran succeeded"]);
  });
});
