"use client";

import { BaseEdge, EdgeLabelRenderer, type EdgeProps, getSmoothStepPath } from "@xyflow/react";
import { Plus } from "lucide-react";
import { useWorkflowBuilderStore } from "@/stores/workflow-builder-store";
import type { InsertFlowEdge, PlainFlowEdge } from "./layout";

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

/** An edge with a "+" halfway, to put a step between two others. */
export function InsertEdge(props: EdgeProps<InsertFlowEdge>) {
  const openPicker = useWorkflowBuilderStore((s) => s.openPicker);
  const [path, labelX, labelY] = getSmoothStepPath({ ...props, borderRadius: 12 });
  const at = props.data?.at;
  const label = props.data?.label;
  return (
    <>
      <BaseEdge id={props.id} path={path} />
      <EdgeLabelRenderer>
        {label && <BranchLabel label={label} x={labelX} y={labelY - 22} />}
        {at && (
          <button
            type="button"
            onClick={() => openPicker({ mode: "step", at })}
            className="nodrag nopan bg-background hover:border-primary hover:text-primary absolute flex h-6 w-6 items-center justify-center rounded-full border transition-colors"
            style={{ transform: `translate(-50%, -50%) translate(${labelX}px, ${labelY}px)`, pointerEvents: "all" }}
            aria-label="Add a step here"
          >
            <Plus className="h-3.5 w-3.5" />
          </button>
        )}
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
