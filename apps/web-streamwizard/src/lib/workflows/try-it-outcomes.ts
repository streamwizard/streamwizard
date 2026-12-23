import type { WorkflowRunMessage } from "@repo/workflows/messages";
import type { OutcomeNote } from "@repo/workflows/outcome-notes";

/** A step's stored outcome, or "waiting" for a Wait the run hasn't moved past yet. */
export type CardOutcome = "ok" | "skipped" | "failed" | "rescheduled" | "waiting";
/** `at`: when the builder heard it (ms), so a Wait can count down from there. */
export type CardOutcomeEntry = { outcome: CardOutcome; message: string | null; at: number; note?: OutcomeNote };
export type CardOutcomes = ReadonlyMap<string, CardOutcomeEntry>;

/** What the cards show, and of which test run. */
export type TestRun = {
  /** Null until the run's first message: only that says its id. */
  runId: string | null;
  outcomes: CardOutcomes;
  /** Test runs a newer one took over from. Their late messages are ignored. */
  older: ReadonlySet<string>;
};

export const NO_TEST_RUN: TestRun = { runId: null, outcomes: new Map(), older: new Set() };

/** Clears the cards for the next test run and stops following the one before it. */
export function nextTestRun({ runId, older }: TestRun): TestRun {
  return { runId: null, outcomes: new Map(), older: runId ? new Set([...older, runId]) : older };
}

/**
 * Folds one message of a test run into what the cards show. An id not seen
 * before is a newer run (another Try it, a replay, a test from another tab),
 * whose first message can come before or after the last ones of the run it
 * takes over from. Returns the same object when the message is of an older run.
 */
export function followTestRun(
  run: TestRun,
  message: WorkflowRunMessage,
  isWait: (nodeId: string) => boolean,
  now?: number,
): TestRun {
  if (run.older.has(message.runId)) return run;
  const current = run.runId === message.runId ? run : { ...nextTestRun(run), runId: message.runId };
  return { ...current, outcomes: applyRunMessage(current.outcomes, message, isWait, now) };
}

/**
 * Folds one live message of a run into its outcomes. A Wait is logged as it
 * starts, so it shows as waiting until the next step logs or the run ends.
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
