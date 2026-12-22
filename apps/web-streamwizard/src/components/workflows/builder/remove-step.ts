"use client";

import { getStep } from "@repo/workflows/catalog/registry";
import { lostSteps, removeStep } from "@repo/workflows/definition/edit";
import { toast } from "sonner";
import { useWorkflowBuilderStore } from "@/stores/workflow-builder-store";

/**
 * Removes a step, the one way every remove control goes: the card's trash
 * button, the panel's "Remove this step" and the Delete key. The trigger
 * can't be removed, only changed. A removal that takes other steps along asks
 * first. The toast offers to undo this removal, and goes away once something
 * else changed.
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
  const { remove, undo } = useWorkflowBuilderStore.getState();
  remove(id);
  const { past } = useWorkflowBuilderStore.getState();
  const isLastChange = () => useWorkflowBuilderStore.getState().past === past;
  const toastId = toast("Step removed", { action: { label: "Undo", onClick: () => isLastChange() && undo() } });
  const stop = useWorkflowBuilderStore.subscribe(() => {
    if (isLastChange()) return;
    stop();
    toast.dismiss(toastId);
  });
}
