import type { WorkflowRunMessage } from "@repo/workflows/messages";
import type { OutcomeNote } from "@repo/workflows/outcome-notes";

/** A step's stored outcome, or "waiting" for a Wait the run hasn't moved past yet. */
export type CardOutcome = "ok" | "skipped" | "failed" | "rescheduled" | "waiting";
/** `at`: when the builder heard it (ms), so a Wait can count down from there. */
export type CardOutcomeEntry = { outcome: CardOutcome; message: string | null; at: number; note?: OutcomeNote };
export type CardOutcomes = ReadonlyMap<string, CardOutcomeEntry>;

/**
 * Folds one live run message into the outcomes the builder's cards show. A
 * Wait is logged as it starts, so it shows as waiting until the next step
 * logs or the run ends.
 */
export function applyRunMessage(
  prev: CardOutcomes,
  message: WorkflowRunMessage,
  isWait: (nodeId: string) => boolean,
  now: number = Date.now(),
): CardOutcomes {
  const next = new Map(prev);
  for (const [nodeId, entry] of next) {
    if (entry.outcome !== "waiting") continue;
    // A run that stopped on a Wait never finished it: drop the ring instead of calling it done.
    if (message.kind === "finished" && message.status !== "succeeded") next.delete(nodeId);
    else next.set(nodeId, { ...entry, outcome: "ok" });
  }
  if (message.kind === "step") {
    const waiting = message.outcome === "ok" && isWait(message.nodeId);
    const note = message.note ? { note: message.note } : {};
    next.set(message.nodeId, { outcome: waiting ? "waiting" : message.outcome, message: message.message, at: now, ...note });
  }
  return next;
}

/** Whole seconds left on a Wait of `seconds` that started at `startedAt`, never below 0. */
export function waitSecondsLeft(seconds: number, startedAt: number, now: number): number {
  return Math.max(0, Math.ceil(seconds - (now - startedAt) / 1000));
}

/** A countdown as "0:05", "12:30" or "1:02:03". */
export function formatCountdown(total: number): string {
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = String(total % 60).padStart(2, "0");
  return h > 0 ? `${h}:${String(m).padStart(2, "0")}:${s}` : `${m}:${s}`;
}
