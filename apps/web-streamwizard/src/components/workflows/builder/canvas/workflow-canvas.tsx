"use client";

import { Background, Controls, ReactFlow, ReactFlowProvider, useReactFlow } from "@xyflow/react";
import "@xyflow/react/dist/style.css";
import { useEffect, useMemo } from "react";
import { useWorkflowBuilderStore } from "@/stores/workflow-builder-store";
import { AddNode } from "./add-node";
import { InsertEdge, PlainEdge } from "./insert-edge";
import { layoutWorkflow } from "./layout";
import { StepNode } from "./step-node";

const NODE_TYPES = { step: StepNode, add: AddNode };
const EDGE_TYPES = { insert: InsertEdge, plain: PlainEdge };

function Canvas() {
  const definition = useWorkflowBuilderStore((s) => s.definition);
  const select = useWorkflowBuilderStore((s) => s.select);
  const { nodes, edges } = useMemo(() => layoutWorkflow(definition), [definition]);
  const { fitView } = useReactFlow();

  // Refit when the shape changes, so a new branch never lands off screen.
  const shape = `${definition.nodes.length}:${definition.edges.length}`;
  useEffect(() => {
    const id = requestAnimationFrame(() => fitView({ padding: 0.2, maxZoom: 1, duration: 200 }));
    return () => cancelAnimationFrame(id);
  }, [shape, fitView]);

  return (
    <ReactFlow
      nodes={nodes}
      edges={edges}
      nodeTypes={NODE_TYPES}
      edgeTypes={EDGE_TYPES}
      nodesDraggable={false}
      nodesConnectable={false}
      elementsSelectable={false}
      onPaneClick={() => select(null)}
      fitView
      fitViewOptions={{ padding: 0.2, maxZoom: 1 }}
      minZoom={0.3}
      maxZoom={1.5}
      proOptions={{ hideAttribution: true }}
    >
      <Background gap={20} size={1} />
      <Controls showInteractive={false} />
    </ReactFlow>
  );
}

/** The locked, auto-laid-out flowchart: pan and zoom, press "+", click a card. Nothing is dragged. */
export function WorkflowCanvas() {
  return (
    <ReactFlowProvider>
      <Canvas />
    </ReactFlowProvider>
  );
}
