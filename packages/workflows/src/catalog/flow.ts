import { z } from "zod";
import { ConditionSchema } from "../conditions/evaluate";
import { defineAction, defineCondition, type StepDef } from "./types";

/** Longest single wait. Delays live in Redis only, so they stay short in v1. */
export const MAX_WAIT_SECONDS = 24 * 60 * 60;

function formatSeconds(seconds: number): string {
  if (seconds % 3600 === 0) return `${seconds / 3600} hour${seconds === 3600 ? "" : "s"}`;
  if (seconds % 60 === 0) return `${seconds / 60} minute${seconds === 60 ? "" : "s"}`;
  return `${seconds} second${seconds === 1 ? "" : "s"}`;
}

export const flowCondition = defineCondition({
  type: "flow.condition",
  kind: "condition",
  provider: "flow",
  label: "Only if",
  icon: "split",
  help: "Check something about the event. The flow continues down Yes or No.",
  config: z.object({ when: ConditionSchema }),
  fields: [{ key: "when", label: "Continue down Yes when", input: "condition" }],
  summary: () => "Check a condition",
});

export const flowWait = defineAction({
  type: "flow.wait",
  kind: "action",
  provider: "flow",
  label: "Wait",
  icon: "timer",
  help: "Pause before the next step.",
  config: z.object({ seconds: z.number().int().min(1).max(MAX_WAIT_SECONDS) }),
  fields: [{ key: "seconds", label: "How long", input: "duration_seconds" }],
  summary: (c) => `Wait ${formatSeconds(c.seconds)}`,
});

export const flowEnd = defineAction({
  type: "flow.end",
  kind: "action",
  provider: "flow",
  label: "End",
  icon: "circle-stop",
  help: "Stop here.",
  config: z.object({}),
  fields: [],
  summary: () => "End",
});

/** Does nothing. Used to test the pipeline end to end (a hand-inserted event). */
export const flowNoop = defineAction({
  type: "flow.noop",
  kind: "action",
  provider: "flow",
  label: "Do nothing",
  icon: "circle-dashed",
  help: "A step that does nothing, for testing.",
  config: z.object({}),
  fields: [],
  summary: () => "Do nothing",
  hidden: true,
});

export const FLOW_STEPS: readonly StepDef[] = [flowCondition, flowWait, flowEnd, flowNoop];
