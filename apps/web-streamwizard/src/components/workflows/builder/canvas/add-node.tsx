"use client";

import { Handle, type NodeProps, Position } from "@xyflow/react";
import { Plus } from "lucide-react";
import { useWorkflowBuilderStore } from "@/stores/workflow-builder-store";
import type { FlowNode } from "./layout";

/** The "+" under a branch that has nothing below it yet. */
export function AddNode({ data }: NodeProps<Extract<FlowNode, { type: "add" }>>) {
  const openPicker = useWorkflowBuilderStore((s) => s.openPicker);
  return (
    <button
      type="button"
      onClick={() => openPicker({ mode: "step", at: data.at })}
      className="bg-background hover:border-primary hover:text-primary flex h-9 w-9 items-center justify-center rounded-full border border-dashed transition-colors"
      aria-label="Add a step"
    >
      <Handle type="target" position={Position.Top} className="!opacity-0" isConnectable={false} />
      <Plus className="h-4 w-4" />
    </button>
  );
}
