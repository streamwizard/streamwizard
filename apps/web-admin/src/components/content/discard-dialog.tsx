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
import type { useDiscardChanges } from "@/hooks/use-discard-changes";

/** Asks before the draft goes back to what is on the site. */
export function DiscardDialog({ open, setOpen, discard }: ReturnType<typeof useDiscardChanges>) {
  return (
    <AlertDialog open={open} onOpenChange={setOpen}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>Discard changes since the last publish?</AlertDialogTitle>
          <AlertDialogDescription>
            Your draft goes back to what&apos;s on the site. The version you have now stays in history.
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>Keep my changes</AlertDialogCancel>
          <AlertDialogAction onClick={discard}>Discard changes</AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
