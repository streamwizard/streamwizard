import type { InsertPoint } from "@repo/workflows/definition/edit";
import type { FlowEdge, FlowNode } from "./layout";

/**
 * Where a step dragged from the sheet can land: every "+" on the canvas, in
 * flow coordinates. A drop goes to the nearest one within reach, so it needn't
 * hit the small "+" itself.
 */

export type DropSlot = { at: InsertPoint; x: number; y: number };

/** How far (flow px) from a "+" a drop still counts as on it. */
export const DROP_REACH = 90;

const center = (node: FlowNode) => ({ x: node.position.x + (node.width ?? 0) / 2, y: node.position.y + (node.height ?? 0) / 2 });

export function dropSlots(nodes: readonly FlowNode[], edges: readonly FlowEdge[]): DropSlot[] {
  const byId = new Map(nodes.map((node) => [node.id, node]));
  const slots: DropSlot[] = [];
  for (const node of nodes) {
    if (node.type === "add") slots.push({ at: node.data.at, ...center(node) });
  }
  for (const edge of edges) {
    if (edge.type !== "insert" || !edge.data) continue;
    const source = byId.get(edge.source);
    const target = byId.get(edge.target);
    if (!source || !target) continue;
    // The "+" sits halfway between the source's bottom and the target's top, like the edge's label.
    const from = { x: center(source).x, y: source.position.y + (source.height ?? 0) };
    const to = { x: center(target).x, y: target.position.y };
    slots.push({ at: edge.data.at, x: (from.x + to.x) / 2, y: (from.y + to.y) / 2 });
  }
  return slots;
}

/** The slot nearest to a point, or null when none is within reach. */
export function nearestSlot(slots: readonly DropSlot[], point: { x: number; y: number }, reach = DROP_REACH): DropSlot | null {
  let best: DropSlot | null = null;
  let bestDistance = reach;
  for (const slot of slots) {
    const distance = Math.hypot(slot.x - point.x, slot.y - point.y);
    if (distance <= bestDistance) {
      best = slot;
      bestDistance = distance;
    }
  }
  return best;
}

export function sameSlot(a: InsertPoint | null | undefined, b: InsertPoint | null | undefined): boolean {
  return !!a && !!b && a.from === b.from && a.kind === b.kind;
}
