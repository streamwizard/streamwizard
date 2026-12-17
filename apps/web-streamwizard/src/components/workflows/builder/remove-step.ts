"use client";

import { getStep } from "@repo/workflows/catalog/registry";
import { toast } from "sonner";
import { useWorkflowBuilderStore } from "@/stores/workflow-builder-store";

/**
 * Removes a step, the one way every remove control goes: the card's trash
 * button, the panel's "Remove this step" and the Delete key. The trigger
 * can't be removed, only changed. The toast offers the same undo as Ctrl+Z.
 */
export function removeStepWithUndo(id: string): void {
  const { definition, remove, undo } = useWorkflowBuilderStore.getState();
  const node = definition.nodes.find((n) => n.id === id);
  if (!node || getStep(node.type)?.kind === "trigger") return;
  remove(id);
  toast("Step removed", { action: { label: "Undo", onClick: undo } });
}
