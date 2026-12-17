"use client";

import { cn } from "@repo/ui";
import { Handle, type NodeProps, Position } from "@xyflow/react";
import { Plus } from "lucide-react";
import { useWorkflowBuilderStore } from "@/stores/workflow-builder-store";
import type { FlowNode } from "./layout";
import { useStepDrop } from "./use-step-drop";

/** The "+" under a branch that has nothing below it yet: click to aim the step sheet here, or drop a step on it. */
export function AddNode({ data }: NodeProps<Extract<FlowNode, { type: "add" }>>) {
  const openPicker = useWorkflowBuilderStore((s) => s.openPicker);
  const aimed = useWorkflowBuilderStore(
    (s) => s.picker?.mode === "step" && s.picker.at.from === data.at.from && s.picker.at.kind === data.at.kind,
  );
  const { dragging, over, dropProps } = useStepDrop(data.at);
  return (
    <button
      type="button"
      onClick={() => openPicker({ mode: "step", at: data.at })}
      {...dropProps}
      className={cn(
        "bg-background hover:border-primary hover:text-primary flex h-9 w-9 items-center justify-center rounded-full border border-dashed transition-all",
        dragging && "border-primary/60 scale-125",
        (over || aimed) && "border-primary bg-primary text-primary-foreground hover:text-primary-foreground border-solid",
      )}
      aria-label="Add a step"
    >
      <Handle type="target" position={Position.Top} className="!opacity-0" isConnectable={false} />
      <Plus className="h-4 w-4" />
    </button>
  );
}
