import { getStep } from "@repo/workflows/catalog/registry";
import type { WorkflowDefinition } from "@repo/workflows/definition/schema";
import { GLOBAL_CATEGORY_LABELS, listVariables, type WorkflowVariable } from "@repo/workflows/definition/variables";
import { joinTemplate, parseTemplate } from "@/components/workflows/builder/settings/template-segments";
import { stepSummary } from "@/components/workflows/step-summary";

/**
 * How the value pickers (the @ list, the Only if / path value list) group
 * their values: one group per step, headed by the name the streamer gave it,
 * else by its card line ("When someone types !test"), the trigger first and then the steps in order, and
 * the built-in values in their own groups ("Time and date", "Random").
 */

export type ValueGroup = { heading: string; variables: WorkflowVariable[] };

const HEADING_MAX = 48;

const CATEGORY_ORDER = Object.keys(GLOBAL_CATEGORY_LABELS) as (keyof typeof GLOBAL_CATEGORY_LABELS)[];

export function groupVariables(variables: readonly WorkflowVariable[], definition: WorkflowDefinition): ValueGroup[] {
  // A heading reads like its card: values in the step's text show by name, not as {{ }}.
  const labels = new Map([...listVariables(definition), ...variables].map((v) => [v.path, v.label]));
  const heading = (type: string, config: unknown) => {
    const text = joinTemplate(
      parseTemplate(stepSummary(type, config)).map((s) =>
        s.type === "text" ? s : { type: "text" as const, text: labels.get(s.path) ?? "a value" },
      ),
    );
    // One line, like the card: a long message is cut.
    return text.length > HEADING_MAX ? `${text.slice(0, HEADING_MAX - 1).trimEnd()}…` : text;
  };
  const isTrigger = (id: string) => getStep(definition.nodes.find((n) => n.id === id)?.type ?? "")?.kind === "trigger";
  const nodeOrder = [...definition.nodes].sort((a, b) => Number(isTrigger(b.id)) - Number(isTrigger(a.id))).map((n) => n.id);

  const groups: ValueGroup[] = [];
  for (const id of nodeOrder) {
    const node = definition.nodes.find((n) => n.id === id);
    const own = variables.filter((v) => v.nodeId === id);
    if (node && own.length > 0) groups.push({ heading: node.label ?? heading(node.type, node.config), variables: own });
  }
  for (const category of CATEGORY_ORDER) {
    const own = variables.filter((v) => v.category === category);
    if (own.length > 0) groups.push({ heading: GLOBAL_CATEGORY_LABELS[category], variables: own });
  }
  return groups;
}

/** The groups as picker options, in group order, each carrying its heading. */
export function groupedValueOptions(variables: readonly WorkflowVariable[], definition: WorkflowDefinition) {
  return groupVariables(variables, definition).flatMap((group) =>
    group.variables.map((variable) => ({ value: variable.path, label: variable.label, group: group.heading })),
  );
}
