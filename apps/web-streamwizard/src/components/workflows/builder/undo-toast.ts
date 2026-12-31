"use client";

import { toast } from "sonner";
import { useWorkflowBuilderStore } from "@/stores/workflow-builder-store";

/**
 * Says what was just removed and offers to undo it. Call it right after the
 * change. The toast goes away once something else changed, so its Undo never
 * takes back a later edit.
 */
export function undoToast(message: string): void {
  const { past, undo } = useWorkflowBuilderStore.getState();
  const isLastChange = () => useWorkflowBuilderStore.getState().past === past;
  const toastId = toast(message, { action: { label: "Undo", onClick: () => isLastChange() && undo() } });
  const stop = useWorkflowBuilderStore.subscribe(() => {
    if (isLastChange()) return;
    stop();
    toast.dismiss(toastId);
  });
}

/** Takes a path away with `remove`. When the store asks first, because the path has steps on it, the toast waits for the OK. */
export function removePathWithUndo(remove: () => void): void {
  const before = useWorkflowBuilderStore.getState();
  remove();
  const { past, losing, askLosing } = useWorkflowBuilderStore.getState();
  const removed = () => undoToast("Path removed");
  if (past !== before.past) removed();
  else if (losing && losing !== before.losing) {
    askLosing({
      ...losing,
      onConfirm: () => {
        losing.onConfirm();
        removed();
      },
    });
  }
}
