import { describe, expect, test } from "bun:test";
import type { WorkflowDefinition } from "@repo/workflows/definition/schema";
import { StepError } from "@/modules/steps/types";
import { harness, job, keptResults } from "./test-kit";

/* "If this step fails": stop the workflow, or go on with the next step. */

const clip = (ifFails?: "go_on"): WorkflowDefinition => ({
  schemaVersion: 1,
  nodes: [
    { id: "t", type: "twitch.raid", config: {} },
    { id: "clip", type: "twitch.create_clip", config: {}, ...(ifFails ? { ifFails } : {}) },
    { id: "end", type: "flow.end", config: {} },
  ],
  edges: [
    { from: "t", to: "clip", kind: "next" },
    { from: "clip", to: "end", kind: "next" },
  ],
});

const refused = async () => {
  throw new StepError("Twitch said no.", false, { note: "reconnect_twitch" });
};

describe("a step that fails", () => {
  test("stops the run when nothing was picked", async () => {
    const h = harness({ definition: clip(), actType: "twitch.create_clip", result: refused });
    expect(await h.executor.run(job("clip"), false)).toMatchObject({ kind: "finished", status: "failed", error: "Twitch said no." });
    expect(h.queued).toEqual([]);
  });

  test("lets the run go on when that was picked: shown as failed, its values empty", async () => {
    const h = harness({ definition: clip("go_on"), actType: "twitch.create_clip", result: refused });
    expect(await h.executor.run(job("clip"), false)).toEqual({ kind: "next", nodeId: "end", delayMs: 0 });
    expect(h.finished).toEqual([]);
    expect(h.logs).toMatchObject([{ outcome: "failed", message: "Twitch said no. The workflow went on." }]);
    const outputs = h.queued[0]?.job.outputs.clip ?? {};
    expect(Object.keys(outputs).length).toBeGreaterThan(0);
    expect(Object.values(outputs).every((value) => value === null)).toBe(true);
  });

  test("is still tried again first, and an error nobody expected still gets reported", async () => {
    const boom = new Error("boom");
    const h = harness({ definition: clip("go_on"), actType: "twitch.create_clip", result: async () => Promise.reject(boom) });
    await expect(h.executor.run(job("clip"), false)).rejects.toBe(boom);
    expect(await h.executor.run(job("clip"), false, 4)).toMatchObject({ kind: "next", nodeId: "end", unexpected: boom });
  });

  test("a retry of the bookkeeping goes on too, without asking Twitch again", async () => {
    let calls = 0;
    const stepResults = keptResults();
    const h = harness({ definition: clip("go_on"), actType: "twitch.create_clip", stepResults, failFirstLog: true, result: async () => (calls++, refused()) });
    await expect(h.executor.run(job("clip"), false)).rejects.toThrow("db blip");
    expect(await h.executor.run(job("clip"), false, 2)).toMatchObject({ kind: "next", nodeId: "end" });
    expect(calls).toBe(1);
  });

  test("a workflow that was switched off ends all the same", async () => {
    const h = harness({ definition: clip("go_on"), actType: "twitch.create_clip", enabled: false });
    expect(await h.executor.run(job("clip"), false)).toMatchObject({ kind: "finished", status: "cancelled" });
  });
});
