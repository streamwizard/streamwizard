import { z } from "zod";
import { type EdgeKind, PATH_ID_PATTERN, pathEdgeKind } from "../definition/schema";
import { type Condition, ConditionSchema, evaluateCondition } from "./evaluate";

/**
 * "Choose a path": named paths checked top to bottom, the first whose
 * condition is true wins, and "Otherwise" catches the rest. Like n8n's
 * Switch and Activepieces' Router in first-match mode. Each path's condition
 * is the same tree as "Only if" (AND groups joined by OR in the builder).
 */

export const MAX_PATHS = 5;

export const PathSchema = z.object({
  id: z.string().regex(PATH_ID_PATTERN),
  name: z.string().trim().min(1, "Give every path a name.").max(40),
  when: ConditionSchema,
});
export type WorkflowPath = z.infer<typeof PathSchema>;

export const PathsSchema = z
  .array(PathSchema)
  .min(1)
  .max(MAX_PATHS)
  .refine((paths) => new Set(paths.map((p) => p.id)).size === paths.length, "Two paths share an id.");

export const OTHERWISE_LABEL = "Otherwise";

/** The paths as stored, read leniently: the builder shows a half-filled step too. */
export function storedPaths(config: Record<string, unknown>): { id: string; name: string }[] {
  const raw = Array.isArray(config.paths) ? config.paths : [];
  return raw.flatMap((item) => {
    const path = item as { id?: unknown; name?: unknown };
    return typeof path.id === "string" && PATH_ID_PATTERN.test(path.id)
      ? [{ id: path.id, name: typeof path.name === "string" ? path.name : "" }]
      : [];
  });
}

/** The way out the run takes: the first path whose condition holds, else Otherwise. */
export function choosePath(paths: readonly { id: string; name: string; when: Condition }[], scope: unknown): { kind: EdgeKind; label: string } {
  const match = paths.find((path) => evaluateCondition(path.when, scope));
  return match ? { kind: pathEdgeKind(match.id), label: match.name } : { kind: "otherwise", label: OTHERWISE_LABEL };
}

/** An id no path in the list has yet ("p1", "p2", ...). */
export function nextPathId(paths: readonly { id: string }[]): string {
  const taken = new Set(paths.map((p) => p.id));
  for (let n = 1; ; n++) if (!taken.has(`p${n}`)) return `p${n}`;
}
