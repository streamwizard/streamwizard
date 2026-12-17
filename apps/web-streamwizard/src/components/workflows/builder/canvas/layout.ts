import dagre from "@dagrejs/dagre";
import type { Edge, Node } from "@xyflow/react";
import { type InsertPoint, insertPoints } from "@repo/workflows/definition/edit";
import type { WorkflowDefinition } from "@repo/workflows/definition/schema";

/**
 * The canvas is a view of the definition, laid out top to bottom by dagre on
 * every change. Nothing about positions is stored. Every edge carries a "+"
 * (an insert point); a branch with nothing below it ends in an "add" node.
 */

export const STEP_SIZE = { width: 280, height: 76 } as const;
const ADD_SIZE = { width: 36, height: 36 } as const;
// React Flow gives a node that can't be selected, dragged or clicked through
// its own handlers `pointer-events: none`, which the cards' buttons inherit.
// The cards handle their own clicks, so turn pointer events back on.
const CLICKABLE = { style: { pointerEvents: "all" } } as const;

export type StepNodeData = { nodeId: string };
export type AddNodeData = { at: InsertPoint };
export type InsertEdgeData = { at: InsertPoint; label: string | null };

export type FlowNode = Node<StepNodeData, "step"> | Node<AddNodeData, "add">;
export type InsertFlowEdge = Edge<InsertEdgeData, "insert">;
export type PlainFlowEdge = Edge<{ label: string | null }, "plain">;
export type FlowEdge = InsertFlowEdge | PlainFlowEdge;

function branchLabel(kind: InsertPoint["kind"]): string | null {
  if (kind === "yes") return "Yes";
  if (kind === "no") return "No";
  return null;
}

export function layoutWorkflow(def: WorkflowDefinition): { nodes: FlowNode[]; edges: FlowEdge[] } {
  const nodes: FlowNode[] = def.nodes.map((node) => ({
    id: node.id,
    type: "step",
    position: { x: 0, y: 0 },
    data: { nodeId: node.id },
    ...STEP_SIZE,
    ...CLICKABLE,
  }));
  const edges: FlowEdge[] = def.edges.map((edge) => ({
    id: `${edge.from}:${edge.kind}`,
    source: edge.from,
    target: edge.to,
    type: "insert",
    data: { at: { from: edge.from, kind: edge.kind }, label: branchLabel(edge.kind) },
  }));

  for (const at of insertPoints(def)) {
    if (def.edges.some((edge) => edge.from === at.from && edge.kind === at.kind)) continue;
    const id = `add:${at.from}:${at.kind}`;
    nodes.push({ id, type: "add", position: { x: 0, y: 0 }, data: { at }, ...ADD_SIZE, ...CLICKABLE });
    edges.push({ id: `${id}:edge`, source: at.from, target: id, type: "plain", data: { label: branchLabel(at.kind) } });
  }

  const graph = new dagre.graphlib.Graph();
  graph.setGraph({ rankdir: "TB", nodesep: 48, ranksep: 56 });
  graph.setDefaultEdgeLabel(() => ({}));
  for (const node of nodes) graph.setNode(node.id, { width: node.width, height: node.height });
  // "yes" before "no" keeps Yes on the left.
  for (const edge of [...edges].sort((a, b) => a.id.localeCompare(b.id))) graph.setEdge(edge.source, edge.target);
  dagre.layout(graph);

  for (const node of nodes) {
    const placed = graph.node(node.id);
    node.position = { x: placed.x - (node.width ?? 0) / 2, y: placed.y - (node.height ?? 0) / 2 };
  }
  return { nodes, edges };
}
