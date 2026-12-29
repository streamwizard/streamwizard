import type { StepContext } from "./types";

/** What a step gets when the engine says something in chat by itself, without a workflow: a timer, or whose turn it is. */
export function contextOutsideRun({ userId, broadcasterId, id, what, seq, chainDepth }: Pick<StepContext, "userId" | "broadcasterId" | "seq" | "chainDepth"> & { id: string; what: string }): StepContext {
  return {
    userId,
    broadcasterId,
    workflowId: id,
    runId: id,
    nodeId: what,
    seq,
    tries: 0,
    idempotencyKey: `${what}:${id}:${seq}`,
    test: false,
    chainDepth,
    chatterId: null,
    person: null,
    eventServerId: null,
    answerTo: null,
  };
}
