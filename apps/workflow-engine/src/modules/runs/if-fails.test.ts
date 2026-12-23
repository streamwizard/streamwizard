import { describe, expect, test } from "bun:test";
import type { WorkflowDefinition } from "@repo/workflows/definition/schema";
import { type StepJob, StepJobSchema } from "@repo/workflows/queues";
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

describe("the steps after one that failed", () => {
  const clipUrl = "{{ steps.clip.clipUrl }}";
  /** clip → chat (says `message`) → later (says `later`) */
  const chain = (message: string, later = "Bye"): WorkflowDefinition => ({
    schemaVersion: 1,
    nodes: [
      { id: "t", type: "twitch.raid", config: {} },
      { id: "clip", type: "twitch.create_clip", config: {}, ifFails: "go_on" },
      { id: "chat", type: "twitch.send_chat", config: { message, sendAs: "bot" } },
      { id: "later", type: "twitch.whisper", config: { userId: "{{ event.from.id }}", message: later } },
    ],
    edges: [
      { from: "t", to: "clip", kind: "next" },
      { from: "clip", to: "chat", kind: "next" },
      { from: "chat", to: "later", kind: "next" },
    ],
  });
  const empty = { clip: { clipUrl: null, clipId: null } };
  const after = (nodeId: string, failed?: string[], outputs: StepJob["outputs"] = empty) => ({ ...job(nodeId, 3), outputs, ...(failed ? { failed } : {}) });

  /** Runs one step; whether it did its work, its line in the history and the job after it. */
  async function run(definition: WorkflowDefinition, step: StepJob) {
    let ran = false;
    const actType = definition.nodes.find((n) => n.id === step.nodeId)?.type;
    const h = harness({ definition, actType, result: async () => ((ran = true), { ok: true }) });
    await h.executor.run(step, false);
    return { ran, log: h.logs[0], next: h.queued[0]?.job };
  }

  test("the failed step is passed on to the next job", async () => {
    const h = harness({ definition: chain("Hi"), actType: "twitch.create_clip", result: refused });
    await h.executor.run(job("clip"), false);
    expect(StepJobSchema.parse(h.queued[0]?.job).failed).toEqual(["clip"]);
  });

  test("one that needs its value is skipped, says why, and the run goes on", async () => {
    const { ran, log, next } = await run(chain(`Here's the clip: ${clipUrl}`), after("chat", ["clip"]));
    expect(ran).toBe(false);
    expect(log).toMatchObject({ outcome: "skipped", message: 'This step needs "Clip link" from "Create a clip", which didn\'t work.' });
    expect(next).toMatchObject({ nodeId: "later", failed: ["clip", "chat"] });
  });

  test("one that needs the skipped step is skipped too", async () => {
    const { ran, log } = await run(chain(clipUrl, "Id {{ steps.chat.messageId }}"), after("later", ["clip", "chat"], { ...empty, chat: { messageId: null } }));
    expect(ran).toBe(false);
    expect(log?.message).toContain('"Send chat message"');
  });

  test("the others run: no value used, or a fallback for it", async () => {
    expect((await run(chain("Thanks!"), after("chat", ["clip"]))).ran).toBe(true);
    const soon = await run(chain('Clip: {{ steps.clip.clipUrl | "soon" }}'), after("chat", ["clip"]));
    expect(soon.ran).toBe(true);
    // Remembered for the steps after it.
    expect(soon.next?.failed).toEqual(["clip"]);
  });

  test("an empty value of a step that was only skipped changes nothing", async () => {
    expect((await run(chain(`Clip: ${clipUrl}`), after("chat"))).ran).toBe(true);
  });
});

describe("a step that goes another way when it doesn't work", () => {
  const split = (type = "twitch.create_clip", config = {}): WorkflowDefinition => ({
    schemaVersion: 1,
    nodes: [
      { id: "t", type: "twitch.raid", config: {} },
      { id: "act", type, config, ifFails: "other_way" },
      { id: "worked", type: "flow.end", config: {} },
      { id: "sorry", type: "flow.end", config: {} },
    ],
    edges: [
      { from: "t", to: "act", kind: "next" },
      { from: "act", to: "worked", kind: "next" },
      { from: "act", to: "sorry", kind: "failed" },
    ],
  });
  const step = (result: Parameters<typeof harness>[0]) => harness({ definition: split(), actType: "twitch.create_clip", ...result });

  test("it failed", async () => {
    const h = step({ result: refused });
    expect(await h.executor.run(job("act"), false)).toMatchObject({ kind: "next", nodeId: "sorry" });
    expect(h.logs[0]).toMatchObject({ outcome: "failed", message: "Twitch said no. The workflow went the other way." });
    expect(h.queued[0]?.job.failed).toEqual(["act"]);
    expect(h.finished).toEqual([]);
  });

  test("it was skipped, or Twitch has to be reconnected first", async () => {
    const offline = step({ result: async () => ({ skip: "You weren't live." }) });
    expect(await offline.executor.run(job("act"), false)).toMatchObject({ nodeId: "sorry" });
    expect(offline.logs[0]).toMatchObject({ outcome: "skipped", message: "You weren't live. The workflow went the other way." });
    const lost = step({ scopes: [] });
    expect(await lost.executor.run(job("act"), false)).toMatchObject({ nodeId: "sorry" });
  });

  test("it worked", async () => {
    const h = step({});
    expect(await h.executor.run(job("act"), false)).toMatchObject({ nodeId: "worked" });
    expect(h.queued[0]?.job.failed).toBeUndefined();
  });

  test("a step that a test leaves out counts as if it worked", async () => {
    const h = harness({ definition: split("twitch.shoutout", { userId: "1" }), actType: "twitch.shoutout" });
    expect(await h.executor.run({ ...job("act"), test: true }, false)).toMatchObject({ nodeId: "worked" });
  });
});
