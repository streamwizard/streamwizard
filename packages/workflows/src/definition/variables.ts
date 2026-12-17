import { getStep } from "../catalog/registry";
import { GLOBAL_VARIABLES } from "../variables/resolve";
import type { WorkflowDefinition } from "./schema";

export type WorkflowVariable = {
  /** What goes between the braces: `event.from.name`, `steps.n2.clip_url`, `global.date`. */
  path: string;
  label: string;
  type: "string" | "number" | "boolean";
  /** Who it comes from, for grouping chips: the trigger, a step label or "Always". */
  source: string;
  /** Set when the value is a Twitch user id: who it is ("Raider"), for "user" fields. */
  person?: string;
  /** Left out of the value pickers, still valid where it's used (OutputDef.hidden). */
  hidden?: boolean;
  /** A fixed set of values (OutputDef.options): pickers offer a dropdown. */
  options?: readonly { value: string; label: string }[];
};

const GLOBAL_LABELS: Record<(typeof GLOBAL_VARIABLES)[number], string> = {
  random_number: "Random number (1 to 100)",
  date: "Today's date",
  time: "Current time",
  weekday: "Day of the week",
};

/**
 * Every value a step in this workflow can insert: the trigger's outputs, the
 * outputs of action steps and the built-in globals. The save check uses the
 * same list, so a chip the builder offers is never rejected on save.
 */
export function listVariables(def: WorkflowDefinition): WorkflowVariable[] {
  const variables: WorkflowVariable[] = [];
  for (const node of def.nodes) {
    const step = getStep(node.type);
    if (!step || step.kind === "condition") continue;
    const prefix = step.kind === "trigger" ? "event" : `steps.${node.id}`;
    for (const output of step.outputs ?? []) {
      const extra = {
        ...(output.person ? { person: output.person } : {}),
        ...(output.hidden ? { hidden: true } : {}),
        ...(output.options ? { options: output.options } : {}),
      };
      variables.push({ path: `${prefix}.${output.key}`, label: output.label, type: output.type, source: step.label, ...extra });
    }
  }
  for (const name of GLOBAL_VARIABLES) {
    variables.push({ path: `global.${name}`, label: GLOBAL_LABELS[name], type: name === "random_number" ? "number" : "string", source: "Always" });
  }
  return variables;
}

/** The values the pickers offer: everything but hidden ones, plus `keep` (the value already chosen) so it still shows. */
export function pickableVariables(variables: readonly WorkflowVariable[], keep?: string): WorkflowVariable[] {
  return variables.filter((variable) => !variable.hidden || variable.path === keep);
}
