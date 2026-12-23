"use client";

import { Handle, type NodeProps, Position } from "@xyflow/react";
import { Plus } from "lucide-react";
import { useWorkflowBuilderStore } from "@/stores/workflow-builder-store";
import type { FlowNode } from "./layout";
import { useSlotLook, useSlotName } from "./use-step-drop";

/** The "+" under a branch that has nothing below it yet: click to aim the step sheet here, or drop a step near it. */
export function AddNode({ data }: NodeProps<Extract<FlowNode, { type: "add" }>>) {
  const openPicker = useWorkflowBuilderStore((s) => s.openPicker);
  const look = useSlotLook(data.at, "border-dashed", "h-9 w-9");
  return (
    <button type="button" onClick={() => openPicker({ mode: "step", at: data.at })} className={look} aria-label={useSlotName(data.at)}>
      <Handle type="target" position={Position.Top} className="!opacity-0" isConnectable={false} />
      <Plus className="h-4 w-4" />
    </button>
  );
}
