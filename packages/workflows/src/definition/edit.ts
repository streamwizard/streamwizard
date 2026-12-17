import { getStep } from "../catalog/registry";
import { branchesOf, END_STEP, isBranching, keptBranch } from "./graph";
import { DEFINITION_SCHEMA_VERSION, type EdgeKind, STEP_LABEL_MAX, type WorkflowDefinition, type WorkflowNode } from "./schema";

/**
 * The builder's edits, as pure functions from one definition to the next.
 * A workflow is a tree under its trigger: every step has one way in, actions
 * have one way on (`next`), branching steps one per branch (`yes`/`no`, a
 * path each and `otherwise`), and a branch stops at its last step or at End.
 * The canvas places a "+" on every edge and under every branch tail; each "+"
 * is an `InsertPoint`.
 */

export { END_STEP };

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
 * `next` for an action; for a branching step on its kept branch (Yes,
 * Otherwise) while every other branch ends at a new End, so all branches
 * exist from the start.
 */
export function insertStep(
  def: WorkflowDefinition,
  at: InsertPoint,
  type: string,
  config?: Record<string, unknown>,
): { definition: WorkflowDefinition; nodeId: string } {
  const node = makeNode(def, type, config ?? getStep(type)?.initialConfig ?? {});
  const nodes = [...def.nodes, node];
  const existing = def.edges.find((edge) => edge.from === at.from && edge.kind === at.kind);
  const edges = def.edges.filter((edge) => edge !== existing);
  edges.push({ from: at.from, to: node.id, kind: at.kind });

  if (isBranching(node)) {
    const branches = branchesOf(node);
    const kept = existing ? keptBranch(branches) : undefined;
    for (const branch of branches) {
      if (branch.kind === kept && existing) {
        edges.push({ from: node.id, to: existing.to, kind: branch.kind });
        continue;
      }
      const end = makeNode({ ...def, nodes }, END_STEP);
      nodes.push(end);
      edges.push({ from: node.id, to: end.id, kind: branch.kind });
    }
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
 * Removes a step. An action's next step moves up into its place. A branching
 * step keeps its kept branch (Yes, Otherwise) and drops everything under the
 * others. The trigger can't be removed, only changed.
 */
export function removeStep(def: WorkflowDefinition, id: string): WorkflowDefinition {
  const node = def.nodes.find((n) => n.id === id);
  const step = node ? getStep(node.type) : undefined;
  if (!node || step?.kind === "trigger") return def;

  const kept = isBranching(node) ? keptBranch(branchesOf(node)) : "next";
  let next: WorkflowDefinition = def;
  for (const edge of def.edges) {
    if (edge.from === id && edge.kind !== kept) next = removeSubtree(next, edge.to);
  }
  const followingId = next.edges.find((e) => e.from === id && e.kind === kept)?.to;

  const incoming = next.edges.find((e) => e.to === id);
  const edges = next.edges
    .filter((e) => e.from !== id && e.to !== id)
    .concat(incoming && followingId ? [{ from: incoming.from, to: followingId, kind: incoming.kind }] : []);
  return { ...next, nodes: next.nodes.filter((n) => n.id !== id), edges };
}

/**
 * Whether a step can be dragged to another "+": actions and Wait, one way in
 * and one way on. The trigger, End and branching steps stay where they are
 * (a branch takes its steps with it, which a move can't place).
 */
export function canMoveStep(def: WorkflowDefinition, id: string): boolean {
  const node = def.nodes.find((n) => n.id === id);
  const step = node ? getStep(node.type) : undefined;
  return !!node && !!step && step.kind === "action" && node.type !== END_STEP && !isBranching(node);
}

/**
 * Moves a step to another "+": it leaves its place (the step after it moves
 * up, like a remove) and goes in at `at` (what was there follows it, like an
 * insert), keeping its id, name and settings. Unchanged when it can't move or
 * `at` is under the step itself.
 */
export function moveStep(def: WorkflowDefinition, id: string, at: InsertPoint): WorkflowDefinition {
  if (!canMoveStep(def, id) || at.from === id) return def;
  const incoming = def.edges.find((e) => e.to === id);
  const following = def.edges.find((e) => e.from === id && e.kind === "next");
  if (!incoming) return def;

  // Take it out: whoever pointed at it now points at what followed it.
  const edges = def.edges.filter((e) => e !== incoming && e !== following);
  if (following) edges.push({ from: incoming.from, to: following.to, kind: incoming.kind });
  if (!def.nodes.some((n) => n.id === at.from)) return def;

  // Put it back in at the "+": what was there now follows it.
  const existing = edges.find((e) => e.from === at.from && e.kind === at.kind);
  const placed = edges.filter((e) => e !== existing);
  placed.push({ from: at.from, to: id, kind: at.kind });
  if (existing) placed.push({ from: id, to: existing.to, kind: "next" });
  return { ...def, edges: placed };
}

/** Swaps what starts the workflow. Its settings start over; the steps below stay. */
export function setTrigger(def: WorkflowDefinition, type: string): WorkflowDefinition {
  const current = def.nodes.find((n) => getStep(n.type)?.kind === "trigger");
  if (!current) return { ...def, nodes: [{ id: "trigger", type, config: {} }, ...def.nodes] };
  return { ...def, nodes: def.nodes.map((n) => (n.id === current.id ? { ...n, type, config: {} } : n)) };
}

/**
 * Saves a step's settings. When they decide its branches ("Choose a path"),
 * the edges follow: a new path starts at a new End, and a removed path takes
 * its steps with it.
 */
export function updateStepConfig(def: WorkflowDefinition, id: string, config: Record<string, unknown>): WorkflowDefinition {
  let next: WorkflowDefinition = { ...def, nodes: def.nodes.map((n) => (n.id === id ? { ...n, config } : n)) };
  const node = next.nodes.find((n) => n.id === id);
  if (!node || !isBranching(node)) return next;

  const kinds = new Set(branchesOf(node).map((branch) => branch.kind));
  for (const edge of next.edges) {
    if (edge.from === id && !kinds.has(edge.kind)) next = removeSubtree(next, edge.to);
  }
  const edges = next.edges.filter((edge) => edge.from !== id || kinds.has(edge.kind));
  const nodes = [...next.nodes];
  for (const kind of kinds) {
    if (edges.some((edge) => edge.from === id && edge.kind === kind)) continue;
    const end = makeNode({ ...next, nodes }, END_STEP);
    nodes.push(end);
    edges.push({ from: id, to: end.id, kind });
  }
  return { ...next, nodes, edges };
}

/**
 * Names a step; a blank name goes back to the step's own label. Spaces are
 * kept while typing ("Greet " on the way to "Greet raider"); the schema trims on save.
 */
export function renameStep(def: WorkflowDefinition, id: string, label: string): WorkflowDefinition {
  const name = label.trim() ? label.slice(0, STEP_LABEL_MAX) : "";
  return {
    ...def,
    nodes: def.nodes.map((n) => {
      if (n.id !== id) return n;
      const { label: _old, ...rest } = n;
      return name ? { ...rest, label: name } : rest;
    }),
  };
}

/** Every place a "+" goes: each edge, and under each step that has a free way out. */
export function insertPoints(def: WorkflowDefinition): InsertPoint[] {
  return def.nodes.flatMap((node) => branchesOf(node).map((branch) => ({ from: node.id, kind: branch.kind })));
}
