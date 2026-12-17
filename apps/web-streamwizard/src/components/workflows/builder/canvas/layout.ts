import dagre from "@dagrejs/dagre";
import type { Edge, Node } from "@xyflow/react";
import { type InsertPoint, insertPoints } from "@repo/workflows/definition/edit";
import { branchesOf } from "@repo/workflows/definition/graph";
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

export function layoutWorkflow(def: WorkflowDefinition): { nodes: FlowNode[]; edges: FlowEdge[] } {
  // Each way out's label ("Yes", a path's name, "Otherwise") and its place left to right.
  const branchInfo = new Map<string, { label: string | null; order: number }>();
  for (const node of def.nodes) {
    branchesOf(node).forEach((branch, order) => branchInfo.set(`${node.id}:${branch.kind}`, { label: branch.label, order }));
  }
  const branchLabel = (from: string, kind: InsertPoint["kind"]) => branchInfo.get(`${from}:${kind}`)?.label ?? null;
  const branchOrder = (from: string, kind: InsertPoint["kind"]) => branchInfo.get(`${from}:${kind}`)?.order ?? 0;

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
    data: { at: { from: edge.from, kind: edge.kind }, label: branchLabel(edge.from, edge.kind) },
  }));

  for (const at of insertPoints(def)) {
    if (def.edges.some((edge) => edge.from === at.from && edge.kind === at.kind)) continue;
    const id = `add:${at.from}:${at.kind}`;
    nodes.push({ id, type: "add", position: { x: 0, y: 0 }, data: { at }, ...ADD_SIZE, ...CLICKABLE });
    edges.push({ id: `${id}:edge`, source: at.from, target: id, type: "plain", data: { label: branchLabel(at.from, at.kind) } });
  }
  const orderOf = (edge: FlowEdge) => {
    const at = edge.type === "insert" ? edge.data?.at : nodes.find((n): n is Extract<FlowNode, { type: "add" }> => n.id === edge.target && n.type === "add")?.data.at;
    return at ? branchOrder(at.from, at.kind) : 0;
  };

  const graph = new dagre.graphlib.Graph();
  graph.setGraph({ rankdir: "TB", nodesep: 48, ranksep: 56 });
  graph.setDefaultEdgeLabel(() => ({}));
  for (const node of nodes) graph.setNode(node.id, { width: node.width, height: node.height });
  // dagre puts the edge it gets last on the left, so branches go in back to
  // front: Yes left of No, paths left to right in the order they're checked, Otherwise last.
  const sorted = [...edges].sort((a, b) => a.source.localeCompare(b.source) || orderOf(b) - orderOf(a));
  for (const edge of sorted) graph.setEdge(edge.source, edge.target);
  dagre.layout(graph);

  for (const node of nodes) {
    const placed = graph.node(node.id);
    node.position = { x: placed.x - (node.width ?? 0) / 2, y: placed.y - (node.height ?? 0) / 2 };
  }
  return { nodes, edges };
}
