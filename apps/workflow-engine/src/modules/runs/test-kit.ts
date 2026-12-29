import { twitchRaid } from "@repo/workflows/catalog/twitch";
import { readDefinition } from "@repo/workflows/definition/migrate";
import type { WorkflowDefinition } from "@repo/workflows/definition/schema";
import type { StepJob } from "@repo/workflows/queues";
import { memoryStore } from "@/modules/limits/test-kit";
import { servicesWith } from "@/modules/steps/twitch/test-kit";
import type { BoundHandler, StateServices, StepServices } from "@/modules/steps/types";
import { createExecutor, type ExecutorDeps } from "./executor";
import { createStepResults, type StepResults } from "./step-results";

/** Shared setup for the executor's tests: a small workflow, its jobs, and an executor that notes what it does. */

export const IDS = {
  run: "11111111-1111-4111-8111-111111111111",
  workflow: "22222222-2222-4222-8222-222222222222",
  user: "33333333-3333-4333-8333-333333333333",
};

export const definition = readDefinition({
  schemaVersion: 1,
  nodes: [
    { id: "t", type: "twitch.raid", config: {} },
    { id: "c", type: "flow.condition", config: { when: { field: "event.viewers", op: "gte", value: 10 } } },
    { id: "act", type: "test.act", config: {} },
    { id: "wait", type: "flow.wait", config: { seconds: 30 } },
    { id: "end", type: "flow.end", config: {} },
  ],
  edges: [
    { from: "t", to: "c", kind: "next" },
    { from: "c", to: "act", kind: "yes" },
    { from: "c", to: "end", kind: "no" },
    { from: "act", to: "wait", kind: "next" },
  ],
});

export function job(nodeId: string, seq = 1, viewers = 42, stepsTaken = seq - 1): StepJob {
  return {
    runId: IDS.run,
    workflowId: IDS.workflow,
    userId: IDS.user,
    version: 1,
    trigger: "twitch.raid",
    nodeId,
    seq,
    stepsTaken,
    tries: 0,
    chainDepth: 0,
    test: false,
    event: { ...twitchRaid.sample, data: { ...twitchRaid.sample.data, viewers } } as StepJob["event"],
    outputs: {},
  };
}

export function harness(
  opts: {
    result?: BoundHandler["run"];
    enabled?: boolean;
    maxSteps?: number;
    scopes?: string[];
    freshScopes?: string[];
    actType?: string;
    actConfig?: Record<string, unknown>;
    /** The paid products the owner has. */
    products?: string[];
    definition?: WorkflowDefinition;
    stepResults?: StepResults;
    /** Whether a timeout job has its wait's claim. */
    waitFree?: boolean;
    /** Stands in for `waitFree`: the real claim on a fake store. */
    claimTimeout?: (waitId: string) => Promise<boolean>;
    /** Who an account belongs to on the other platform. Left out: nobody linked. */
    linkedViewer?: ExecutorDeps["waits"]["linkedViewer"];
    /** The first step log write fails (a Supabase blip after the handler ran). */
    failFirstLog?: boolean;
    /** Saved values (steps/state/fake-state). */
    state?: StateServices;
    /** What came of telling the phone. Left out: it got it. */
    phone?: StepServices["phone"];
  } = {},
) {
  const notified: string[] = [];
  /** What analytics counted: "ran succeeded", "step flow.noop ok". */
  const counted: string[] = [];
  let failedOnce = false;
  const waits: unknown[] = [];
  /** What the wait step did, in order. */
  const waitCalls: string[] = [];
  const logs: { seq: number; nodeId: string; outcome: string; message: string | null; detail?: unknown }[] = [];
  const finished: { status: string; error: string | null }[] = [];
  const queued: { job: StepJob; jobId: string; delayMs: number }[] = [];
  const handler: BoundHandler = { type: "test.act", run: opts.result ?? (async () => ({ ok: true, outputs: { id: "x" } })) };
  // "test.act" isn't a catalog step; stand in for one by reusing flow.noop's catalog entry.
  const def = { ...definition, nodes: definition.nodes.map((n) => (n.type === "test.act" ? { ...n, type: opts.actType ?? "flow.noop", config: opts.actConfig ?? (opts.actType ? { userId: "1" } : {}) } : n)) };
  const executor = createExecutor({
    workflow: async () => ({ id: IDS.workflow, user_id: IDS.user, enabled: opts.enabled ?? true, current_version: 1 }),
    definition: async () => ({ ok: true, definition: opts.definition ?? def }),
    stepResults: opts.stepResults ?? { get: async () => null, save: async () => {} },
    waits: {
      idFor: (runId, seq) => `${runId}-${seq}`,
      create: async (wait) => {
        waits.push(wait);
        waitCalls.push("create");
      },
      keepJob: async () => void waitCalls.push("keepJob"),
      claimTimeout: opts.claimTimeout ?? (async () => opts.waitFree ?? true),
      linkedViewer: opts.linkedViewer ?? (async () => null),
    },
    mediaUrl: (key) => `https://cdn.test/${key}`,
    handler: (type) => (type === (opts.actType ?? "flow.noop") ? handler : undefined),
    maxSteps: async () => opts.maxSteps ?? 20,
    logStep: async (line) => {
      if (opts.failFirstLog && logs.length === 0 && !failedOnce) {
        failedOnce = true;
        throw new Error("db blip");
      }
      logs.push({ seq: line.seq, nodeId: line.nodeId, outcome: line.outcome, message: line.message, ...(line.detail ? { detail: line.detail } : {}) });
    },
    finishRun: async (_id, status, error) => {
      finished.push({ status, error });
    },
    enqueue: async (j, o) => {
      queued.push({ job: j, ...o });
    },
    hasProduct: async (_userId, product) => opts.products?.includes(product) ?? false,
    grantedScopes: async (_userId, fresh) => (fresh ? opts.freshScopes : undefined) ?? opts.scopes ?? null,
    notify: (_userId, message) => {
      notified.push(message.kind);
    },
    counts: {
      ran: (_run, outcome) => void counted.push(`ran ${outcome}`),
      step: (_run, type, outcome) => void counted.push(`step ${type} ${outcome}`),
      skipped: () => {},
    },
    services: {
      ...servicesWith({}),
      twitch: () => {
        throw new Error("no twitch in tests");
      },
      ...(opts.state ? { state: opts.state } : {}),
      ...(opts.phone ? { phone: opts.phone } : {}),
    },
    now: () => Date.parse("2026-12-17T20:00:00Z"),
  });
  return { executor, logs, finished, queued, notified, counted, waits, waitCalls };
}

/** Kept results as the engine keeps them, in memory. */
export const keptResults = (): StepResults => createStepResults(memoryStore());
