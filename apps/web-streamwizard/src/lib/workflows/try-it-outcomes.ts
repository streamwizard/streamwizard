import type { WorkflowRunMessage } from "@repo/workflows/messages";

/** A step's stored outcome, or "waiting" for a Wait the run hasn't moved past yet. */
export type CardOutcome = "ok" | "skipped" | "failed" | "rescheduled" | "waiting";
export type CardOutcomes = ReadonlyMap<string, { outcome: CardOutcome; message: string | null }>;

/**
 * Folds one live run message into the outcomes the builder's cards show. A
 * Wait is logged as it starts, so it shows as waiting until the next step
 * logs or the run ends.
 */
export function applyRunMessage(prev: CardOutcomes, message: WorkflowRunMessage, isWait: (nodeId: string) => boolean): CardOutcomes {
  const next = new Map(prev);
  for (const [nodeId, entry] of next) {
    if (entry.outcome !== "waiting") continue;
    // A run that stopped on a Wait never finished it: drop the ring instead of calling it done.
    if (message.kind === "finished" && message.status !== "succeeded") next.delete(nodeId);
    else next.set(nodeId, { ...entry, outcome: "ok" });
  }
  if (message.kind === "step") {
    const waiting = message.outcome === "ok" && isWait(message.nodeId);
    next.set(message.nodeId, { outcome: waiting ? "waiting" : message.outcome, message: message.message });
  }
  return next;
}
