import type { TrackedState } from "./instance-lookup";

// Asks whether an instance is still running until there is an answer. A lookup
// that failed is asked again, first after 5 s and then less and less often.

const FIRST_RECHECK_MS = 5_000;
const MAX_RECHECK_MS = 60_000;

export interface AskUntilKnownDeps {
  ask: () => Promise<TrackedState>;
  onAnswer: (state: Exclude<TrackedState, "unknown">) => void;
  /** Wait this long before the first question. */
  delayMs?: number;
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (id: unknown) => void;
}

/** Starts asking; the returned function stops it, and no answer comes after that. */
export function askUntilKnown(deps: AskUntilKnownDeps): () => void {
  const setTimer = deps.setTimer ?? ((fn, ms) => setTimeout(fn, ms));
  const clearTimer = deps.clearTimer ?? ((id) => clearTimeout(id as ReturnType<typeof setTimeout>));
  let stopped = false;
  let recheckMs = FIRST_RECHECK_MS;

  const run = async () => {
    const state = await deps.ask();
    if (stopped) return;
    if (state !== "unknown") return deps.onAnswer(state);
    timer = setTimer(run, recheckMs);
    recheckMs = Math.min(recheckMs * 2, MAX_RECHECK_MS);
  };
  let timer = setTimer(run, deps.delayMs ?? 0);

  return () => {
    stopped = true;
    clearTimer(timer);
  };
}
