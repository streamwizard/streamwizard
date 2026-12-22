import { describe, expect, test } from "bun:test";
import { twitchFollow } from "@repo/workflows/catalog/twitch";
import type { StepJob } from "@repo/workflows/queues";
import { keepWaitingJob, resumeWaitingRuns } from "./waits";

const RUN = "11111111-1111-4111-8111-111111111111";
const WAIT = "22222222-2222-4222-8222-222222222222";
const USER = "33333333-3333-4333-8333-333333333333";

const waiting: StepJob = {
  runId: RUN,
  workflowId: "44444444-4444-4444-8444-444444444444",
  userId: USER,
  version: 1,
  nodeId: "wf",
  seq: 3,
  stepsTaken: 2,
  tries: 0,
  chainDepth: 0,
  test: false,
  event: twitchFollow.sample,
  outputs: {},
};

function harness(match: unknown, claimed = true) {
  const kv = new Map<string, string>();
  const store = { get: async (k: string) => kv.get(k) ?? null, set: async (k: string, v: string) => void kv.set(k, v) };
  const enqueued: { job: StepJob; jobId: string }[] = [];
  const dropped: string[] = [];
  const deps = {
    openFor: async () => [{ id: WAIT, match: match as never }],
    consume: async () => claimed,
    store,
    enqueue: async (job: StepJob, jobId: string) => void enqueued.push({ job, jobId }),
    dropTimeout: async (jobId: string) => void dropped.push(jobId),
  };
  return { deps, store, enqueued, dropped };
}

const followJob = { event: twitchFollow.sample, userId: USER, chainDepth: 0, test: false };

describe("resuming waiting runs", () => {
  test("a matching event claims the wait, queues It happened and drops the timeout", async () => {
    const h = harness({ personId: "67890" });
    await keepWaitingJob(h.store, WAIT, waiting, 300);
    expect(await resumeWaitingRuns(h.deps, followJob)).toBe(1);
    expect(h.enqueued[0]?.job).toMatchObject({ nodeId: "wf", seq: 4, resume: { waitId: WAIT, outcome: "happened", values: { name: "SampleViewer" } } });
    expect(h.enqueued[0]?.jobId).toEndWith("_event");
    expect(h.dropped).toHaveLength(1);
  });

  test("someone else, a claimed wait or a Try it sample moves nothing", async () => {
    const other = harness({ personId: "1" });
    await keepWaitingJob(other.store, WAIT, waiting, 300);
    expect(await resumeWaitingRuns(other.deps, followJob)).toBe(0);
    const taken = harness({}, false);
    await keepWaitingJob(taken.store, WAIT, waiting, 300);
    expect(await resumeWaitingRuns(taken.deps, followJob)).toBe(0);
    const sample = harness({});
    expect(await resumeWaitingRuns(sample.deps, { ...followJob, test: true })).toBe(0);
  });
});
