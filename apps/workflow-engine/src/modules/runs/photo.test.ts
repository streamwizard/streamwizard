import { describe, expect, test } from "bun:test";
import { type WorkflowPhoneCommand, WorkflowPhoneCommandSchema } from "@repo/schemas/workflow-phone";
import { readDefinition } from "@repo/workflows/definition/migrate";
import type { StepJob } from "@repo/workflows/queues";
import type { OverlayDelivery } from "@/modules/steps/types";
import { harness, IDS, job } from "./test-kit";

// "Take a photo of my stream": the run is parked until the photo is in, or there won't be one.

const workflow = (config: Record<string, unknown> = {}) =>
  readDefinition({
    schemaVersion: 1,
    nodes: [
      { id: "t", type: "twitch.raid", config: {} },
      { id: "photo", type: "phone.snapshot", config },
      { id: "taken", type: "flow.end", config: {} },
      { id: "none", type: "flow.end", config: {} },
    ],
    edges: [
      { from: "t", to: "photo", kind: "next" },
      { from: "photo", to: "taken", kind: "path:done" },
      { from: "photo", to: "none", kind: "path:missing" },
    ],
  });

function photoRun(config: Record<string, unknown> = {}, delivery: OverlayDelivery = "delivered", waitFree = true) {
  const sent: WorkflowPhoneCommand[] = [];
  const h = harness({
    definition: workflow(config),
    waitFree,
    phone: async (_userId, command) => {
      sent.push(command);
      return delivery;
    },
  });
  return { ...h, sent, resume: (resume: StepJob["resume"]) => h.executor.run({ ...job("photo", 2), resume }, false) };
}

const WAIT = `${IDS.run}-1`;

describe("take a photo of my stream", () => {
  test("asks the phone and parks the run for the countdown and a minute", async () => {
    const h = photoRun({ countdown: "5", show: "viewers", sound: true, buzz: false, keep: true });
    expect(await h.executor.run(job("photo", 1), false)).toEqual({ kind: "waiting" });
    expect(h.sent).toEqual([{ id: WAIT, command: "snapshot", countdown: 5, show: "viewers", sound: true, buzz: false, keep: true }]);
    expect(WorkflowPhoneCommandSchema.safeParse(h.sent[0]).success).toBe(true);
    expect(h.waitCalls).toEqual(["keepJob", "create"]);
    expect(h.waits[0]).toMatchObject({ id: WAIT, topic: "phone.photo", match: { photoId: WAIT }, expiresAt: "2026-12-17T20:01:05.000Z" });
    expect(h.queued[0]).toMatchObject({ delayMs: 65_000, job: { seq: 2, resume: { waitId: WAIT, outcome: "timeout" } } });
  });

  test("the photo goes on down Photo taken with its link", async () => {
    const h = photoRun();
    await h.resume({ waitId: WAIT, outcome: "happened", values: { key: "assets/u/photo.jpg", problem: "" } });
    expect(h.queued[0]?.job).toMatchObject({ nodeId: "taken", outputs: { photo: { url: "https://cdn.test/assets/u/photo.jpg" } } });
    expect(h.logs[0]).toMatchObject({ outcome: "ok", message: "Photo taken" });
  });

  test.each([
    ["the phone says why", { outcome: "happened", values: { key: "", problem: "not_live" } }, "your phone wasn't live"],
    ["nothing came in time", { outcome: "timeout" }, "didn't get here in time"],
  ] as const)("no photo when %s", async (_name, resume, why) => {
    const h = photoRun();
    await h.resume({ waitId: WAIT, ...resume });
    expect(h.queued[0]?.job).toMatchObject({ nodeId: "none", outputs: { photo: { url: null } } });
    expect(h.logs[0]?.outcome).toBe("skipped");
    expect(h.logs[0]?.message).toContain(why);
  });

  test("a phone that isn't there gives No photo at once", async () => {
    const h = photoRun({}, "not_open");
    await h.executor.run(job("photo", 1), false);
    expect(h.queued[0]).toMatchObject({ delayMs: 0, job: { resume: { outcome: "timeout", values: { problem: "not_open" } } } });
    await h.resume(h.queued[0]?.job.resume);
    expect(h.queued[1]?.job.nodeId).toBe("none");
    expect(h.logs[1]?.message).toContain("wasn't listening");
  });

  test("the time runs out after the photo got here: nothing more happens", async () => {
    const h = photoRun({}, "delivered", false);
    expect(await h.resume({ waitId: WAIT, outcome: "timeout" })).toEqual({ kind: "waiting" });
    expect(h.queued).toEqual([]);
  });
});
