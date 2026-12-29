import { getStep } from "../catalog/registry";
import { cutText } from "../lib/text";
import { branchesOf, END_STEP, isBranching, keptBranch } from "./graph";
import { DEFINITION_SCHEMA_VERSION, type EdgeKind, STEP_LABEL_MAX, type WorkflowDefinition, type WorkflowNode } from "./schema";

/**
 * The builder's edits, as pure functions from one definition to the next.
 * A workflow is a tree under its trigger: every step has one way in, actions
 * have one way on (`next`), branching steps one per branch (`yes`/`no`, a
 * path each and `otherwise`, `next` and `failed`), and a branch stops at its last step or at End.
 * The canvas places a "+" on every edge and under every branch tail; each "+"
 * is an `InsertPoint`.
 */

export { END_STEP };

/** Where a new step goes: after `from`, on its `kind` way out. */
export type InsertPoint = { from: string; kind: EdgeKind };

/**
 * An id no step had before: "send_chat-3f9a1c07". Counting up would give a
 * removed step's id to the next one, and with it the texts that still use the
 * old step's values and the old step's runs.
 */
function nodeIdFor(def: WorkflowDefinition, type: string): string {
  const base = (type.split(".").pop() ?? "step").replace(/[^A-Za-z0-9_-]/g, "").slice(0, 30) || "step";
  const taken = new Set(def.nodes.map((node) => node.id));
  for (;;) {
    const id = `${base}-${crypto.randomUUID().slice(0, 8)}`;
    if (!taken.has(id)) return id;
  }
}

function makeNode(def: WorkflowDefinition, type: string, config: Record<string, unknown> = {}): WorkflowNode {
  return { id: nodeIdFor(def, type), type, config };
}

/** The settings a new step starts with. */
function startingConfig(type: string): Record<string, unknown> {
  return getStep(type)?.initialConfig ?? {};
}

/** A workflow that only knows what starts it. */
export function definitionWithTrigger(type: string, config: Record<string, unknown> = startingConfig(type)): WorkflowDefinition {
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
  const node = makeNode(def, type, config ?? startingConfig(type));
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

/** The "+" under the last step, or null when the workflow splits: then there is more than one end. */
export function lastSlot(def: WorkflowDefinition): InsertPoint | null {
  let node = def.nodes.find(({ type }) => getStep(type)?.kind === "trigger");
  while (node && !isBranching(node) && node.type !== END_STEP) {
    const { id } = node;
    const edge = def.edges.find(({ from, kind }) => from === id && kind === "next");
    if (!edge) return { from: id, kind: "next" };
    node = def.nodes.find((other) => other.id === edge.to);
  }
  return null;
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

/** Closes a branch that lost its last step: every way out of a branching step needs one, if only End. */
function endOpenBranch(def: WorkflowDefinition, at: InsertPoint): WorkflowDefinition {
  const parent = def.nodes.find((n) => n.id === at.from);
  if (!parent || !isBranching(parent) || def.edges.some((e) => e.from === at.from && e.kind === at.kind)) return def;
  const end = makeNode(def, END_STEP);
  return { ...def, nodes: [...def.nodes, end], edges: [...def.edges, { from: at.from, to: end.id, kind: at.kind }] };
}

/** The steps an edit takes away besides `except` (the one it is about). End doesn't count: there is nothing in it to lose. */
export function lostSteps(before: WorkflowDefinition, after: WorkflowDefinition, except?: string): WorkflowNode[] {
  const kept = new Set(after.nodes.map((node) => node.id));
  return before.nodes.filter((node) => node.id !== except && node.type !== END_STEP && !kept.has(node.id));
}

/**
 * Removes a step. An action's next step moves up into its place; a branch it
 * leaves empty ends. A branching step keeps its kept branch (Yes, Otherwise)
 * and drops everything under the others. The trigger can't be removed, only
 * changed.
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
  const removed = { ...next, nodes: next.nodes.filter((n) => n.id !== id), edges };
  return incoming ? endOpenBranch(removed, incoming) : removed;
}

/**
 * Whether a step can be dragged to another "+": every step but the trigger
 * and End. A branching step takes its branches and everything on them along.
 */
export function canMoveStep(def: WorkflowDefinition, id: string): boolean {
  const node = def.nodes.find((n) => n.id === id);
  const step = node ? getStep(node.type) : undefined;
  return !!node && !!step && step.kind !== "trigger" && node.type !== END_STEP;
}

/**
 * The end of a step's main line: follow `next`, or a branching step's kept
 * branch (Yes, Otherwise), until it stops. `endId` is set when it stops at an
 * End, which the caller may replace.
 */
function keptTail(def: WorkflowDefinition, id: string): InsertPoint & { endId?: string } {
  let current = id;
  const seen = new Set<string>();
  while (!seen.has(current)) {
    seen.add(current);
    const node = def.nodes.find((n) => n.id === current);
    const kind = node && isBranching(node) ? (keptBranch(branchesOf(node)) ?? "next") : "next";
    const edge = def.edges.find((e) => e.from === current && e.kind === kind);
    if (!edge) return { from: current, kind };
    if (def.nodes.find((n) => n.id === edge.to)?.type === END_STEP) return { from: current, kind, endId: edge.to };
    current = edge.to;
  }
  return { from: current, kind: "next" };
}

/** Whether the step after it is its `next`, also when it goes another way if it doesn't work. */
function hasNext(node: WorkflowNode): boolean {
  return branchesOf(node).some((branch) => branch.kind === "next");
}

/**
 * Moves a step to another "+", keeping its id, name and settings.
 *
 * An action leaves its place (the step after it moves up, like a remove) and
 * goes in at `at` (what was there follows it, like an insert). The steps for
 * when it doesn't work come along.
 *
 * A branching step moves with everything on its branches, and what was at the
 * new "+" goes on at the end of its kept branch (Yes, Otherwise), in place of
 * an End there. A branch left empty ends.
 *
 * Unchanged when the step can't move, `at` is its own place, or `at` is on
 * the step itself or below it.
 */
export function moveStep(def: WorkflowDefinition, id: string, at: InsertPoint): WorkflowDefinition {
  const node = def.nodes.find((n) => n.id === id);
  const incoming = def.edges.find((e) => e.to === id);
  if (!node || !incoming || !canMoveStep(def, id)) return def;
  if (incoming.from === at.from && incoming.kind === at.kind) return def;
  const branching = !hasNext(node);
  // What comes along: a branching step takes all its branches, an action only what's under "It didn't work".
  const along = branching ? def : { ...def, edges: def.edges.filter((e) => e.from !== id || e.kind !== "next") };
  if (descendants(along, id).has(at.from)) return def;
  if (!def.nodes.some((n) => n.id === at.from)) return def;

  // Take it out.
  const following = branching ? undefined : def.edges.find((e) => e.from === id && e.kind === "next");
  const left = def.edges.filter((e) => e !== incoming && e !== following);
  if (following) left.push({ from: incoming.from, to: following.to, kind: incoming.kind });
  const { nodes, edges: closed } = endOpenBranch({ ...def, edges: left }, incoming);
  let edges = closed;

  // Put it in at the "+".
  const existing = edges.find((e) => e.from === at.from && e.kind === at.kind);
  edges = edges.filter((e) => e !== existing);
  edges.push({ from: at.from, to: id, kind: at.kind });
  if (!existing) return branching ? { ...def, nodes, edges } : endOpenBranch({ ...def, nodes, edges }, { from: id, kind: "next" });
  if (!branching) return { ...def, nodes, edges: [...edges, { from: id, to: existing.to, kind: "next" }] };

  const tail = keptTail({ ...def, nodes, edges }, id);
  const placed = edges.filter((e) => !(tail.endId && e.to === tail.endId));
  placed.push({ from: tail.from, to: existing.to, kind: tail.kind });
  return { ...def, nodes: nodes.filter((n) => n.id !== tail.endId), edges: placed };
}

/**
 * Where "Move up" and "Move down" put a step: before the step above it, after
 * the step below it. Null when there is no such place: right under the
 * trigger, or with nothing but End below. A branching step only moves up; what
 * is under it is on its branches.
 */
export function stepNeighbours(def: WorkflowDefinition, id: string): { up: InsertPoint | null; down: InsertPoint | null } {
  const node = def.nodes.find((n) => n.id === id);
  if (!node || !canMoveStep(def, id)) return { up: null, down: null };
  const above = def.edges.find((e) => e.to === id)?.from;
  const aboveThat = def.edges.find((e) => e.to === above);
  const belowId = def.edges.find((e) => e.from === id && e.kind === "next")?.to;
  const below = def.nodes.find((n) => n.id === belowId && n.type !== END_STEP);
  return {
    up: aboveThat ? { from: aboveThat.from, kind: aboveThat.kind } : null,
    down: below ? { from: below.id, kind: isBranching(below) ? (keptBranch(branchesOf(below)) ?? "next") : "next" } : null,
  };
}

/** Swaps what starts the workflow. Its settings start over (picking the same one keeps them); the steps below stay. */
export function setTrigger(def: WorkflowDefinition, type: string): WorkflowDefinition {
  const config = startingConfig(type);
  const current = def.nodes.find((n) => getStep(n.type)?.kind === "trigger");
  if (current?.type === type) return def;
  if (!current) return { ...def, nodes: [{ id: "trigger", type, config }, ...def.nodes] };
  return { ...def, nodes: def.nodes.map((n) => (n.id === current.id ? { ...n, type, config } : n)) };
}

/**
 * Makes the edges follow a step's ways out after an edit: a new way starts at
 * a new End, and one that is gone takes its steps with it.
 */
function syncBranches(def: WorkflowDefinition, id: string): WorkflowDefinition {
  const node = def.nodes.find((n) => n.id === id);
  if (!node) return def;
  let next = def;
  const kinds = new Set(branchesOf(node).map((branch) => branch.kind));
  for (const edge of next.edges) {
    if (edge.from === id && !kinds.has(edge.kind)) next = removeSubtree(next, edge.to);
  }
  for (const kind of kinds) next = endOpenBranch(next, { from: id, kind });
  return next;
}

/** Saves a step's settings. When they decide its branches ("Choose a path"), the edges follow. */
export function updateStepConfig(def: WorkflowDefinition, id: string, config: Record<string, unknown>): WorkflowDefinition {
  return syncBranches({ ...def, nodes: def.nodes.map((n) => (n.id === id ? { ...n, config } : n)) }, id);
}

/**
 * Names a step; a blank name goes back to the step's own label. Spaces are
 * kept while typing ("Greet " on the way to "Greet raider"); the schema trims on save.
 */
export function renameStep(def: WorkflowDefinition, id: string, label: string): WorkflowDefinition {
  const name = label.trim() ? cutText(label, STEP_LABEL_MAX) : "";
  return {
    ...def,
    nodes: def.nodes.map((n) => {
      if (n.id !== id) return n;
      const { label: _old, ...rest } = n;
      return name ? { ...rest, label: name } : rest;
    }),
  };
}

/** What a streamer can pick for when a step fails. */
export type IfFails = "stop" | NonNullable<WorkflowNode["ifFails"]>;

/** Picks what happens when a step fails. Going another way adds a way out for it; picking something else removes that way and its steps. */
export function setIfFails(def: WorkflowDefinition, id: string, choice: IfFails): WorkflowDefinition {
  const nodes = def.nodes.map((n) => {
    if (n.id !== id) return n;
    const { ifFails: _old, ...rest } = n;
    return choice === "stop" ? rest : { ...rest, ifFails: choice };
  });
  return syncBranches({ ...def, nodes }, id);
}

/** Every place a "+" goes: each edge, and under each step that has a free way out. */
export function insertPoints(def: WorkflowDefinition): InsertPoint[] {
  return def.nodes.flatMap((node) => branchesOf(node).map((branch) => ({ from: node.id, kind: branch.kind })));
}
