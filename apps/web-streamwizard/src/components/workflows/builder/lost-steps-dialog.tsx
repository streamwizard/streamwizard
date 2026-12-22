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
import { type LosingSteps, useWorkflowBuilderStore } from "@/stores/workflow-builder-store";

function words({ why, count }: LosingSteps): { title: string; description: string } {
  const steps = count === 1 ? "1 step" : `${count} steps`;
  if (why === "end") return { title: `End here and remove ${steps}?`, description: "Nothing runs after End, so what comes after this point goes away." };
  if (why === "path") return { title: `Remove this path and its ${steps}?`, description: "The steps on this path go with it." };
  return { title: `Remove this step and ${steps} more?`, description: "The steps on the branches that go with it are removed too." };
}

/** Asks before an edit that also takes other steps away, with how many. */
export function LostStepsDialog() {
  const losing = useWorkflowBuilderStore((s) => s.losing);
  const askLosing = useWorkflowBuilderStore((s) => s.askLosing);
  const text = losing && words(losing);

  return (
    <AlertDialog open={losing !== null} onOpenChange={(open) => !open && askLosing(null)}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle data-record="true">{text?.title}</AlertDialogTitle>
          <AlertDialogDescription data-record="true">{text?.description} You can still undo it.</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>Keep them</AlertDialogCancel>
          <AlertDialogAction
            onClick={() => {
              askLosing(null);
              losing?.onConfirm();
            }}
          >
            Remove
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
