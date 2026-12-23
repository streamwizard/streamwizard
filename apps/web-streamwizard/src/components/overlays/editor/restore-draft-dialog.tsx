"use client";

import { RestoreChangesDialog, savedAgo } from "@repo/ui/components/restore-changes-dialog";
import type { OverlayDraftPrompt } from "@/hooks/overlays/use-overlay-draft";

export function RestoreDraftDialog({ open, savedAt, savedElsewhere, onRestore, onDiscard }: OverlayDraftPrompt) {
  return (
    <RestoreChangesDialog open={open} onRestore={onRestore} onDiscard={onDiscard}>
      You have changes from {savedAgo(savedAt)} that were never saved. Bring
      them back, or start from the version that is saved.
      {savedElsewhere &&
        " This overlay was also saved somewhere else since. If you restore and save, your changes replace that version. Widgets that were added there stay."}
    </RestoreChangesDialog>
  );
}
