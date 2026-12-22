"use client";

import { BaseEdge, EdgeLabelRenderer, type EdgeProps, getSmoothStepPath } from "@xyflow/react";
import type { InsertPoint } from "@repo/workflows/definition/edit";
import { Plus } from "lucide-react";
import { useWorkflowBuilderStore } from "@/stores/workflow-builder-store";
import type { InsertFlowEdge, PlainFlowEdge } from "./layout";
import { useSlotLook, useSlotName } from "./use-step-drop";

function BranchLabel({ label, x, y }: { label: string; x: number; y: number }) {
  return (
    <div
      className="bg-muted text-muted-foreground pointer-events-none absolute rounded px-1.5 py-0.5 text-[11px] font-medium"
      style={{ transform: `translate(-50%, -50%) translate(${x}px, ${y}px)` }}
      data-record="true"
    >
      {label}
    </div>
  );
}

/** The "+" halfway along an edge: click to aim the step sheet here, or drop a step on it. */
function EdgePlus({ at, x, y }: { at: InsertPoint; x: number; y: number }) {
  const openPicker = useWorkflowBuilderStore((s) => s.openPicker);
  const look = useSlotLook(at, "absolute", "h-6 w-6");
  return (
    <button
      type="button"
      onClick={() => openPicker({ mode: "step", at })}
      className={look}
      style={{ transform: `translate(-50%, -50%) translate(${x}px, ${y}px)`, pointerEvents: "all" }}
      aria-label={useSlotName(at)}
    >
      <Plus className="h-3.5 w-3.5" />
    </button>
  );
}

/** An edge with a "+" halfway, to put a step between two others. */
export function InsertEdge(props: EdgeProps<InsertFlowEdge>) {
  const [path, labelX, labelY] = getSmoothStepPath({ ...props, borderRadius: 12 });
  const at = props.data?.at;
  const label = props.data?.label;
  return (
    <>
      <BaseEdge id={props.id} path={path} />
      <EdgeLabelRenderer>
        {label && <BranchLabel label={label} x={labelX} y={labelY - 22} />}
        {at && <EdgePlus at={at} x={labelX} y={labelY} />}
      </EdgeLabelRenderer>
    </>
  );
}

/** The line down to a branch's "+" node, with its Yes / No label. */
export function PlainEdge(props: EdgeProps<PlainFlowEdge>) {
  const [path, labelX, labelY] = getSmoothStepPath({ ...props, borderRadius: 12 });
  const label = props.data?.label;
  return (
    <>
      <BaseEdge id={props.id} path={path} style={{ strokeDasharray: "4 4" }} />
      {label && (
        <EdgeLabelRenderer>
          <BranchLabel label={label} x={labelX} y={labelY} />
        </EdgeLabelRenderer>
      )}
    </>
  );
}
