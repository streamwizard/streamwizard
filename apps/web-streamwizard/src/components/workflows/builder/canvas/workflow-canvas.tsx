"use client";

import { Background, Controls, ReactFlow, type ReactFlowInstance, ReactFlowProvider, useReactFlow, useStore } from "@xyflow/react";
import "@xyflow/react/dist/style.css";
import { type CSSProperties, type DragEvent, useEffect, useMemo, useRef } from "react";
import { useWorkflowBuilderStore } from "@/stores/workflow-builder-store";
import { AddNode } from "./add-node";
import { dropSlots, nearestSlot } from "./drop-slots";
import { InsertEdge, PlainEdge } from "./insert-edge";
import { type FlowEdge, type FlowNode, layoutWorkflow } from "./layout";
import { useBuilderStatus } from "../builder-status";
import { StepNode } from "./step-node";
import { showsOutcomeBubble } from "./step-outcome";
import { MOVE_DRAG_TYPE, STEP_DRAG_TYPE } from "./use-step-drop";

const NODE_TYPES = { step: StepNode, add: AddNode };
const EDGE_TYPES = { insert: InsertEdge, plain: PlainEdge };

/** Smaller than this and nobody can read the cards. */
const READABLE_ZOOM = 0.7;
const SPACE_ABOVE = 40;

/** React Flow's zoom buttons are white of their own; these are its variables, set to the app's tokens so they follow the theme. */
const CONTROLS_STYLE = {
  "--xy-controls-button-background-color": "var(--card)",
  "--xy-controls-button-background-color-hover": "var(--accent)",
  "--xy-controls-button-color": "var(--card-foreground)",
  "--xy-controls-button-color-hover": "var(--accent-foreground)",
  "--xy-controls-button-border-color": "var(--border)",
} as CSSProperties;

/**
 * Whether a drag is one of ours: a step from the sheet or a card being moved.
 * The drag's own data types say so in most browsers, but not every browser
 * shows custom types while dragging, so the builder's own drag state (set on
 * dragstart) counts too.
 */
function carriesStep(e: DragEvent): boolean {
  const { dragging, movingId } = useWorkflowBuilderStore.getState();
  return dragging !== null || movingId !== null || e.dataTransfer.types.includes(STEP_DRAG_TYPE) || e.dataTransfer.types.includes(MOVE_DRAG_TYPE);
}

function isMove(e: DragEvent): boolean {
  return useWorkflowBuilderStore.getState().movingId !== null || e.dataTransfer.types.includes(MOVE_DRAG_TYPE);
}

function Canvas() {
  const definition = useWorkflowBuilderStore((s) => s.definition);
  const select = useWorkflowBuilderStore((s) => s.select);
  const insertAt = useWorkflowBuilderStore((s) => s.insertAt);
  const move = useWorkflowBuilderStore((s) => s.move);
  const setMoving = useWorkflowBuilderStore((s) => s.setMoving);
  const setDropAt = useWorkflowBuilderStore((s) => s.setDropAt);
  const setDragging = useWorkflowBuilderStore((s) => s.setDragging);
  const { nodes, edges } = useMemo(() => layoutWorkflow(definition), [definition]);
  const slots = useMemo(() => dropSlots(nodes, edges), [nodes, edges]);
  const { outcomes } = useBuilderStatus();
  // A card with a note beside it sits above the cards next to it, so the note isn't hidden under them.
  const shown = useMemo(
    () => nodes.map((n) => (n.type === "step" && showsOutcomeBubble(outcomes.get(n.data.nodeId)) ? { ...n, zIndex: 10 } : n)),
    [nodes, outcomes],
  );
  const { screenToFlowPosition, getViewport, setCenter } = useReactFlow();
  const size = { width: useStore((s) => s.width), height: useStore((s) => s.height) };

  // The view stays where the streamer put it. It only moves when a step just
  // added would be off screen, and then without zooming. (Refitting on every
  // change made the canvas jump on each insert, like it was being dragged.)
  const seen = useRef<Set<string> | null>(null);
  useEffect(() => {
    const ids = new Set(nodes.filter((n) => n.type === "step").map((n) => n.id));
    const before = seen.current;
    seen.current = ids;
    if (!before) return;
    const added = nodes.find((n) => n.type === "step" && !before.has(n.id));
    if (!added || !size.width || !size.height) return;
    const { x, y, zoom } = getViewport();
    const cx = added.position.x + (added.width ?? 0) / 2;
    const cy = added.position.y + (added.height ?? 0) / 2;
    const sx = cx * zoom + x;
    const sy = cy * zoom + y;
    if (sx < 0 || sy < 0 || sx > size.width || sy > size.height) setCenter(cx, cy, { zoom, duration: 200 });
  }, [nodes, getViewport, setCenter, size.width, size.height]);

  // A workflow too big to read in one view opens at its start instead. The fit button shows all of it.
  const openReadable = ({ getZoom, setViewport }: ReactFlowInstance<FlowNode, FlowEdge>) => {
    const start = nodes[0];
    if (!start || getZoom() >= READABLE_ZOOM) return;
    const middle = start.position.x + (start.width ?? 0) / 2;
    void setViewport({ x: size.width / 2 - middle * READABLE_ZOOM, y: SPACE_ABOVE - start.position.y * READABLE_ZOOM, zoom: READABLE_ZOOM });
  };

  const slotAt = (e: DragEvent) => nearestSlot(slots, screenToFlowPosition({ x: e.clientX, y: e.clientY }));

  return (
    // Drops are handled here for the whole canvas: a step dragged from the
    // sheet, or a card being moved, lands on the nearest "+" within reach.
    <div
      className="h-full w-full"
      onDragOver={(e) => {
        if (!carriesStep(e)) return;
        e.preventDefault();
        const slot = slotAt(e);
        e.dataTransfer.dropEffect = slot ? (isMove(e) ? "move" : "copy") : "none";
        setDropAt(slot?.at ?? null);
      }}
      onDragLeave={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDropAt(null);
      }}
      onDrop={(e) => {
        if (!carriesStep(e)) return;
        e.preventDefault();
        e.stopPropagation();
        const slot = slotAt(e);
        const { dragging: draggingAtStart, movingId: movingAtStart } = useWorkflowBuilderStore.getState();
        setDropAt(null);
        setDragging(null);
        setMoving(null);
        if (!slot) return;
        // The drag data first, else what the builder noted when the drag started.
        const movedId = e.dataTransfer.getData(MOVE_DRAG_TYPE) || movingAtStart;
        if (movedId) return move(movedId, slot.at);
        const type = e.dataTransfer.getData(STEP_DRAG_TYPE) || draggingAtStart;
        if (type) insertAt(slot.at, type);
      }}
    >
      <ReactFlow
        nodes={shown}
        edges={edges}
        nodeTypes={NODE_TYPES}
        edgeTypes={EDGE_TYPES}
        nodesDraggable={false}
        nodesConnectable={false}
        elementsSelectable={false}
        // The cards and the "+" are buttons of their own; without these every line and card is a tab stop too.
        nodesFocusable={false}
        edgesFocusable={false}
        onPaneClick={() => select(null)}
        // A double-click on a card opens its details; it shouldn't zoom the canvas too.
        zoomOnDoubleClick={false}
        fitView
        onInit={openReadable}
        fitViewOptions={{ padding: 0.2, maxZoom: 1 }}
        minZoom={0.3}
        maxZoom={1.5}
        proOptions={{ hideAttribution: true }}
      >
        <Background gap={20} size={1} />
        <Controls showInteractive={false} className="overflow-hidden rounded-md border" style={CONTROLS_STYLE} />
      </ReactFlow>
    </div>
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
