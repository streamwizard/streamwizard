import { getStep } from "../catalog/registry";
import { DEFINITION_SCHEMA_VERSION, type EdgeKind, type WorkflowDefinition, type WorkflowNode } from "./schema";

/**
 * The builder's edits, as pure functions from one definition to the next.
 * A workflow is a tree under its trigger: every step has one way in, actions
 * have one way on (`next`), conditions two (`yes`, `no`), and a branch stops
 * at its last step or at End. The canvas places a "+" on every edge and
 * under every branch tail; each "+" is an `InsertPoint`.
 */

export const END_STEP = "flow.end";

/** Where a new step goes: after `from`, on its `kind` way out. */
export type InsertPoint = { from: string; kind: EdgeKind };

function nodeIdFor(def: WorkflowDefinition, type: string): string {
  const base = (type.split(".").pop() ?? "step").replace(/[^A-Za-z0-9_-]/g, "").slice(0, 30) || "step";
  const taken = new Set(def.nodes.map((node) => node.id));
  for (let n = 1; ; n++) {
    const id = `${base}-${n}`;
    if (!taken.has(id)) return id;
  }
}

function makeNode(def: WorkflowDefinition, type: string, config: Record<string, unknown> = {}): WorkflowNode {
  return { id: nodeIdFor(def, type), type, config };
}

/** A workflow that only knows what starts it. */
export function definitionWithTrigger(type: string, config: Record<string, unknown> = {}): WorkflowDefinition {
  return { schemaVersion: DEFINITION_SCHEMA_VERSION, nodes: [{ id: "trigger", type, config }], edges: [] };
}

/**
 * Puts a step at an insert point. What was there before moves below it: on
 * `next` for an action, on `yes` for a condition (whose `no` ends at a new
 * End, so both branches exist from the start).
 */
export function insertStep(
  def: WorkflowDefinition,
  at: InsertPoint,
  type: string,
  config: Record<string, unknown> = {},
): { definition: WorkflowDefinition; nodeId: string } {
  const node = makeNode(def, type, config);
  const nodes = [...def.nodes, node];
  const existing = def.edges.find((edge) => edge.from === at.from && edge.kind === at.kind);
  const edges = def.edges.filter((edge) => edge !== existing);
  edges.push({ from: at.from, to: node.id, kind: at.kind });

  if (getStep(type)?.kind === "condition") {
    const withNode = { ...def, nodes };
    let yesTo = existing?.to;
    if (!yesTo) {
      const end = makeNode(withNode, END_STEP);
      nodes.push(end);
      yesTo = end.id;
    }
    const noEnd = makeNode({ ...def, nodes }, END_STEP);
    nodes.push(noEnd);
    edges.push({ from: node.id, to: yesTo, kind: "yes" }, { from: node.id, to: noEnd.id, kind: "no" });
  } else if (existing && type !== END_STEP) {
    edges.push({ from: node.id, to: existing.to, kind: "next" });
  } else if (existing) {
    // End closes the branch: whatever followed is dropped with it.
    return { definition: removeSubtree({ ...def, nodes, edges }, existing.to), nodeId: node.id };
  }
  return { definition: { ...def, nodes, edges }, nodeId: node.id };
}

function descendants(def: WorkflowDefinition, id: string): Set<string> {
  const seen = new Set([id]);
  const queue = [id];
  while (queue.length > 0) {
    const current = queue.shift() as string;
    for (const edge of def.edges) {
      if (edge.from === current && !seen.has(edge.to)) {
        seen.add(edge.to);
        queue.push(edge.to);
      }
    }
  }
  return seen;
}

function removeSubtree(def: WorkflowDefinition, rootId: string): WorkflowDefinition {
  const gone = descendants(def, rootId);
  return {
    ...def,
    nodes: def.nodes.filter((node) => !gone.has(node.id)),
    edges: def.edges.filter((edge) => !gone.has(edge.from) && !gone.has(edge.to)),
  };
}

/**
 * Removes a step. An action's next step moves up into its place. A condition
 * keeps its Yes branch and drops everything under No. The trigger can't be
 * removed, only changed.
 */
export function removeStep(def: WorkflowDefinition, id: string): WorkflowDefinition {
  const node = def.nodes.find((n) => n.id === id);
  const step = node ? getStep(node.type) : undefined;
  if (!node || step?.kind === "trigger") return def;

  let next: WorkflowDefinition = def;
  let followingId: string | undefined;
  if (step?.kind === "condition") {
    const no = def.edges.find((e) => e.from === id && e.kind === "no");
    if (no) next = removeSubtree(next, no.to);
    followingId = next.edges.find((e) => e.from === id && e.kind === "yes")?.to;
  } else {
    followingId = def.edges.find((e) => e.from === id && e.kind === "next")?.to;
  }

  const incoming = next.edges.find((e) => e.to === id);
  const edges = next.edges
    .filter((e) => e.from !== id && e.to !== id)
    .concat(incoming && followingId ? [{ from: incoming.from, to: followingId, kind: incoming.kind }] : []);
  return { ...next, nodes: next.nodes.filter((n) => n.id !== id), edges };
}

/** Swaps what starts the workflow. Its settings start over; the steps below stay. */
export function setTrigger(def: WorkflowDefinition, type: string): WorkflowDefinition {
  const current = def.nodes.find((n) => getStep(n.type)?.kind === "trigger");
  if (!current) return { ...def, nodes: [{ id: "trigger", type, config: {} }, ...def.nodes] };
  return { ...def, nodes: def.nodes.map((n) => (n.id === current.id ? { ...n, type, config: {} } : n)) };
}

export function updateStepConfig(def: WorkflowDefinition, id: string, config: Record<string, unknown>): WorkflowDefinition {
  return { ...def, nodes: def.nodes.map((n) => (n.id === id ? { ...n, config } : n)) };
}

/** Every place a "+" goes: each edge, and under each step that has a free way out. */
export function insertPoints(def: WorkflowDefinition): InsertPoint[] {
  const points: InsertPoint[] = [];
  for (const node of def.nodes) {
    const step = getStep(node.type);
    if (node.type === END_STEP) continue;
    const kinds: EdgeKind[] = step?.kind === "condition" ? ["yes", "no"] : ["next"];
    for (const kind of kinds) points.push({ from: node.id, kind });
  }
  return points;
}
