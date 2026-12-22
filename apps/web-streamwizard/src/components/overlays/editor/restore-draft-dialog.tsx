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
import { relativeTime } from "@/lib/relative-time";
import type { OverlayDraftPrompt } from "@/hooks/overlays/use-overlay-draft";

export function RestoreDraftDialog({ open, savedAt, onRestore, onDiscard }: OverlayDraftPrompt) {
  return (
    <AlertDialog open={open} onOpenChange={(next) => !next && onDiscard()}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>Pick up where you left off?</AlertDialogTitle>
          <AlertDialogDescription>
            You have changes from {relativeTime(savedAt)} that were never saved. Bring
            them back, or start from the version that is saved.
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel onClick={onDiscard}>Use the saved one</AlertDialogCancel>
          <AlertDialogAction onClick={onRestore}>Restore my changes</AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
