import { getStep } from "../catalog/registry";
import { isFieldShown, visibleFields } from "../catalog/types";
import { pathsWithoutFallback, templatePaths } from "../variables/resolve";
import type { WorkflowDefinition, WorkflowNode } from "./schema";
import { listVariables, type WorkflowVariable } from "./variables";

/**
 * Which other steps use a step's values: a `{{ steps.<id>.x }}` (or, for the
 * trigger, `{{ event.x }}`) in a text setting, or a condition that checks one.
 * For the step details window, so a streamer sees what breaks before they
 * remove or change a step.
 */

export type ValueUse = {
  nodeId: string;
  /** The step's own name, else its label. */
  stepName: string;
  /** The setting's label ("Message"), or its key when the catalog has none. */
  setting: string;
  path: string;
  /** The value's label ("Chatter's name"). */
  valueLabel: string;
};

/** Every value path in a setting: template tokens in any text (as `inText` reads them), and the field a condition checks. */
function pathsIn(value: unknown, out: Set<string>, inText = templatePaths): void {
  if (typeof value === "string") {
    for (const path of inText(value)) out.add(path);
  } else if (Array.isArray(value)) {
    for (const item of value) pathsIn(item, out, inText);
  } else if (value && typeof value === "object") {
    const leaf = value as Record<string, unknown>;
    if (typeof leaf.field === "string" && typeof leaf.op === "string") out.add(leaf.field);
    for (const child of Object.values(leaf)) pathsIn(child, out, inText);
  }
}

/** Whether any step uses a value under this path ("event.invite"), also one that never runs. Takes a definition as it is saved. */
export function usesValue(definition: unknown, path: string): boolean {
  const paths = new Set<string>();
  pathsIn(definition, paths);
  return [...paths].some((used) => used === path || used.startsWith(`${path}.`));
}

/**
 * The first value a step needs from one of the `failed` steps: used in a
 * setting that counts now, without a fallback. Null when it can do without them.
 */
export function neededFromFailed(def: WorkflowDefinition, node: WorkflowNode, failed: readonly string[]): WorkflowVariable | null {
  const step = getStep(node.type);
  if (!step || failed.length === 0) return null;
  const paths = new Set<string>();
  for (const field of step.fields) {
    if (isFieldShown(field, node.config, step)) pathsIn(node.config[field.key], paths, pathsWithoutFallback);
  }
  return listVariables(def).find((v) => v.nodeId !== undefined && failed.includes(v.nodeId) && paths.has(v.path)) ?? null;
}

export function usesOfStep(def: WorkflowDefinition, nodeId: string): ValueUse[] {
  const own = new Map(listVariables(def).filter((v) => v.nodeId === nodeId).map((v) => [v.path, v.label]));
  if (own.size === 0) return [];
  const uses: ValueUse[] = [];
  for (const node of def.nodes) {
    if (node.id === nodeId) continue;
    const step = getStep(node.type);
    for (const [key, value] of Object.entries(node.config ?? {})) {
      const paths = new Set<string>();
      pathsIn(value, paths);
      for (const path of paths) {
        const valueLabel = own.get(path);
        if (!valueLabel) continue;
        const setting = (step && visibleFields(step, node.config ?? {}).find((f) => f.key === key)?.label) ?? key;
        uses.push({ nodeId: node.id, stepName: node.label ?? step?.label ?? node.type, setting, path, valueLabel });
      }
    }
  }
  return uses;
}
