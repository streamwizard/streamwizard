import { beforeEach, describe, expect, mock, test } from "bun:test";
import { DelayedError } from "bullmq";
import type { StepJob } from "@repo/workflows/queues";
import { harness, IDS, job } from "./test-kit";

const reported: { context: string; extra?: Record<string, unknown> }[] = [];
mock.module("@repo/sentry", () => ({
  ...require("@repo/sentry"),
  reportError: (_error: unknown, context: string, extra?: Record<string, unknown>) => void reported.push({ context, extra }),
}));

const tracked: string[] = [];
const metrics = await import("@repo/metrics");
mock.module("@repo/metrics", () => ({
  ...metrics,
  trackWorkflowJob: (_queue: string, outcome: string) => void tracked.push(outcome),
}));

/** The members of `wf:places:taken`: "<user id> <job id>". */
let taken: string[] = [];
/** The scripts of the place table (place-table.ts), for one engine with two places. */
async function runCommand(command: string, [, , , , , userId, jobId]: string[]) {
  taken = taken.filter((member) => member !== `${userId} ${jobId}`);
  if (command === "placesTake") taken.push(`${userId} ${jobId}`);
  return ["", ["engine 2"], taken, []];
}

/** What BullMQ would call for each job. */
let processJob: (job: unknown) => Promise<void>;
const bullmq = await import("bullmq");
mock.module("bullmq", () => ({
  ...bullmq,
  Worker: class {
    constructor(_queue: string, processor: typeof processJob) {
      processJob = processor;
    }
    on() {}
    once() {}
    getBackend = () => ({ client: Promise.resolve({ defineCommand() {}, runCommand }) });
  },
}));

const { closeGivenUp, createStepsWorker } = await import("./worker");

const dbAway = new Error("db away");
/** A job as BullMQ hands it to "failed": `finishedOn` is only set once it gets no more tries. */
const failedJob = (data: unknown, finishedOn?: number) => ({ id: "j1", data, finishedOn });

describe("a step job that failed", () => {
  beforeEach(() => void reported.splice(0));

  test("ends its run and is reported when it gets no more tries", async () => {
    const h = harness();
    await closeGivenUp(h.executor, failedJob(job("act", 2), Date.now()), dbAway);
    expect(h.finished).toEqual([{ status: "failed", error: "This run stopped unexpectedly." }]);
    expect(h.notified).toEqual(["finished"]);
    expect(h.counted).toEqual(["ran failed"]);
    expect(reported).toEqual([{ context: "steps.gave_up", extra: { runId: IDS.run, nodeId: "act" } }]);
  });

  test("does nothing while another try follows", async () => {
    const h = harness();
    await closeGivenUp(h.executor, failedJob(job("act", 2)), dbAway);
    expect(h.finished).toEqual([]);
    expect(reported).toEqual([]);
  });

  test("a run that can't be closed either is reported too", async () => {
    const giveUp = async () => {
      throw dbAway;
    };
    await closeGivenUp({ giveUp }, failedJob(job("act", 2), Date.now()), dbAway);
    expect(reported.map((report) => report.context)).toEqual(["steps.gave_up", "steps.close_run"]);
  });
});

describe("a step job whose streamer has no room", () => {
  test("is put off without counting as done, failed or a try", async () => {
    tracked.splice(0);
    const busy = Promise.withResolvers<void>();
    const ran: { nodeId: string; lastAttempt: boolean; attempt?: number }[] = [];
    const run = async ({ nodeId }: StepJob, lastAttempt: boolean, attempt?: number) => {
      ran.push({ nodeId, lastAttempt, attempt });
      if (nodeId === "slow") await busy.promise;
      return { kind: "waiting" } as const;
    };
    createStepsWorker({ run, giveUp: async () => {} }, {}, 2);
    const delayed: string[] = [];
    const queued = (nodeId: string, userId: string) => ({
      id: nodeId,
      timestamp: 1,
      token: "t",
      data: { ...job(nodeId), userId },
      opts: { attempts: 7 },
      attemptsMade: 0,
      moveToDelayed: async () => void delayed.push(nodeId),
    });

    const slow = processJob(queued("slow", IDS.user));
    await expect(processJob(queued("second", IDS.user))).rejects.toBeInstanceOf(DelayedError);
    expect(delayed).toEqual(["second"]);
    expect(tracked).toEqual([]);

    // Another streamer's goes at once.
    await processJob(queued("quick", IDS.workflow));
    expect(tracked).toEqual(["completed"]);

    busy.resolve();
    await slow;
    expect(ran.map(({ nodeId }) => nodeId)).toEqual(["slow", "quick"]);
    await processJob(queued("second", IDS.user));
    expect(ran.at(-1)).toEqual({ nodeId: "second", lastAttempt: false, attempt: 1 });
    expect(tracked).toEqual(["completed", "completed", "completed"]);
  });
});
