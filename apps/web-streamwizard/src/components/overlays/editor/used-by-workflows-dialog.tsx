"use client";

import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@repo/ui";
import { quoteNames } from "@/lib/overlays/workflow-uses";
import { useOverlayStore } from "@/stores/overlay-editor-store";

/** Asks before an element goes that a workflow still uses, with which workflows. */
export function UsedByWorkflowsDialog() {
  const removing = useOverlayStore((s) => s.removing);
  const answerRemoving = useOverlayStore((s) => s.answerRemoving);
  const names = removing?.workflows ?? [];

  return (
    <AlertDialog open={removing !== null} onOpenChange={(open) => !open && answerRemoving(false)}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle data-record="true">{names.length === 1 ? "A workflow uses this" : "Workflows use this"}</AlertDialogTitle>
          <AlertDialogDescription>
            Delete it and {quoteNames(names)} will skip the steps that need it, until you pick something else there.
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>Keep it</AlertDialogCancel>
          <AlertDialogAction onClick={() => answerRemoving(true)}>Delete anyway</AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
