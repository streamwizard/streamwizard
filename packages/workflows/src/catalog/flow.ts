import { z } from "zod";
import { ConditionSchema } from "../conditions/evaluate";
import { OTHERWISE_LABEL, PathsSchema, storedPaths } from "../conditions/paths";
import { pathShares, RandomPathsSchema, storedRandomPaths } from "../conditions/random-split";
import { pathEdgeKind } from "../definition/schema";
import { defineAction, defineCondition, type StepDef } from "./types";

/** Longest single wait. Delays live in Redis only, so they stay short in v1. */
export const MAX_WAIT_SECONDS = 24 * 60 * 60;

/** "90 seconds", "5 minutes", "1 hour": a time in the largest whole unit. */
export function formatSeconds(seconds: number): string {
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

export const flowChoosePath = defineCondition({
  type: "flow.choose_path",
  kind: "condition",
  provider: "flow",
  label: "Choose a path",
  icon: "git-branch",
  help: "Up to 5 paths, checked from the top: the first that matches is taken, Otherwise catches the rest.",
  config: z.object({ paths: PathsSchema }),
  fields: [{ key: "paths", label: "Paths", input: "paths" }],
  initialConfig: { paths: [{ id: "p1", name: "Path 1", when: { all: [] } }] },
  branches: (config) => [
    ...storedPaths(config).map((path) => ({ kind: pathEdgeKind(path.id), label: path.name || "Unnamed path" })),
    { kind: "otherwise" as const, label: OTHERWISE_LABEL },
  ],
  summary: (c) => `${c.paths.map((p) => p.name).join(", ")} or ${OTHERWISE_LABEL.toLowerCase()}`,
});

export const flowRandomSplit = defineCondition({
  type: "flow.random_split",
  kind: "condition",
  provider: "flow",
  label: "Random split",
  icon: "shuffle",
  help: "Take one of 2 to 5 paths at random. A bigger weight is taken more often.",
  config: z.object({ paths: RandomPathsSchema }),
  fields: [{ key: "paths", label: "Paths", input: "random_paths" }],
  initialConfig: {
    paths: [
      { id: "p1", name: "Path A", weight: 50 },
      { id: "p2", name: "Path B", weight: 50 },
    ],
  },
  branches: (config) => {
    const paths = storedRandomPaths(config);
    const shares = pathShares(paths);
    return paths.map((path, i) => ({ kind: pathEdgeKind(path.id), label: `${path.name || "Unnamed path"} · ${shares[i]}%` }));
  },
  summary: (c) => `Random: ${c.paths.map((p) => p.name).join(" or ")}`,
});

export const flowWait = defineAction({
  type: "flow.wait",
  kind: "action",
  provider: "flow",
  label: "Wait",
  icon: "timer",
  help: "Pause before the next step.",
  config: z.object({ seconds: z.number().int().min(1).max(MAX_WAIT_SECONDS) }),
  fields: [{ key: "seconds", label: "How long", input: "duration_seconds", min: 1, max: MAX_WAIT_SECONDS }],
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

export const FLOW_STEPS: readonly StepDef[] = [flowCondition, flowChoosePath, flowRandomSplit, flowWait, flowEnd, flowNoop];
