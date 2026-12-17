import { describe, expect, test } from "bun:test";
import { twitchChatMessage, twitchFollow, twitchRaid } from "@repo/workflows/catalog/twitch";
import { readDefinition } from "@repo/workflows/definition/migrate";
import { type EventJob, type StepJob, stepJobId } from "@repo/workflows/queues";
import { createIntake } from "./intake";

const USER = "33333333-3333-4333-8333-333333333333";
const WF = "22222222-2222-4222-8222-222222222222";

const raidFlow = readDefinition({
  schemaVersion: 1,
  nodes: [
    { id: "t", type: "twitch.raid", config: {} },
    { id: "n", type: "flow.noop", config: {} },
  ],
  edges: [{ from: "t", to: "n", kind: "next" }],
});

function harness(opts: { allow?: boolean; exists?: boolean; own?: boolean } = {}) {
  const runs: { id: string; finished?: unknown }[] = [];
  const queued: { job: StepJob; jobId: string }[] = [];
  const intake = createIntake({
    isOwnMessage: async () => opts.own ?? false,
    triggers: async (_u, type) =>
      type === "stream.raid" || type === "stream.chat_message"
        ? [{ workflow_id: WF, trigger_type: type === "stream.raid" ? "twitch.raid" : "twitch.chat_message", config: {}, version: 3 }]
        : [],
    definition: async () => raidFlow,
    maxRunsPerMinute: async () => 30,
    allowRun: async () => opts.allow ?? true,
    startRun: async (run) => {
      runs.push(run);
      return !opts.exists;
    },
    enqueue: async (job, o) => {
      queued.push({ job, jobId: o.jobId });
    },
    runId: (wf, evt) => `${wf}|${evt}`,
  });
  return { intake, runs, queued };
}

const raidJob: EventJob = { event: twitchRaid.sample, userId: USER, chainDepth: 0, test: false };

describe("intake", () => {
  test("a matching event writes the run and queues its first step on the pinned version", async () => {
    const h = harness();
    const out = await h.intake.handle(raidJob);
    expect(out.started).toEqual([`${WF}|evt_twitch_sample`]);
    expect(h.queued[0]).toMatchObject({ jobId: stepJobId(`${WF}|evt_twitch_sample`, 1), job: { nodeId: "n", seq: 1, version: 3 } });
  });

  test("a duplicate event starts nothing", async () => {
    const h = harness({ exists: true });
    expect((await h.intake.handle(raidJob)).skipped).toEqual([{ workflowId: WF, reason: "duplicate" }]);
    expect(h.queued).toEqual([]);
  });

  test("over the per-minute cap the run is recorded as skipped", async () => {
    const h = harness({ allow: false });
    await h.intake.handle(raidJob);
    expect(h.runs[0]?.finished).toEqual({ status: "skipped", error: "Skipped: more than 30 runs started in one minute." });
    expect(h.queued).toEqual([]);
  });

  test("loop guard: our own chat messages and deep chains are ignored", async () => {
    const own = harness({ own: true });
    expect((await own.intake.handle({ ...raidJob, event: twitchChatMessage.sample })).ignored).toBe("own_message");
    const deep = harness();
    expect((await deep.intake.handle({ ...raidJob, chainDepth: 4 })).ignored).toBe("chain_too_deep");
  });

  test("no matching workflow, nothing happens", async () => {
    const h = harness();
    const follow: EventJob = { ...raidJob, event: twitchFollow.sample };
    expect(await h.intake.handle(follow)).toEqual({ started: [], skipped: [] });
  });
});
