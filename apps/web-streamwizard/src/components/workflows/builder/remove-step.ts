"use client";

import { getStep } from "@repo/workflows/catalog/registry";
import { lostSteps, removeStep } from "@repo/workflows/definition/edit";
import { useWorkflowBuilderStore } from "@/stores/workflow-builder-store";
import { undoToast } from "./undo-toast";

/**
 * Removes a step, the one way every remove control goes: the card's trash
 * button, the panel's "Remove this step" and the Delete key. The trigger
 * can't be removed, only changed. A removal that takes other steps along asks
 * first.
 */
export function removeStepWithUndo(id: string): void {
  const { definition, askLosing } = useWorkflowBuilderStore.getState();
  const node = definition.nodes.find((n) => n.id === id);
  if (!node || getStep(node.type)?.kind === "trigger") return;
  const count = lostSteps(definition, removeStep(definition, id), id).length;
  if (count > 0) askLosing({ why: "remove", count, onConfirm: () => removeNow(id) });
  else removeNow(id);
}

function removeNow(id: string): void {
  useWorkflowBuilderStore.getState().remove(id);
  undoToast("Step removed");
}
