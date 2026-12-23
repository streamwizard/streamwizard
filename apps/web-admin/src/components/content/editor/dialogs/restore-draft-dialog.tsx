"use client";

import { RestoreChangesDialog, savedAgo } from "@repo/ui/components/restore-changes-dialog";
import type { DraftRecoveryPrompt } from "@/hooks/use-content-draft-recovery";

export function RestoreDraftDialog({ open, savedAt, behind, copies, onRestore, onDiscard }: DraftRecoveryPrompt) {
  return (
    <RestoreChangesDialog open={open} onRestore={onRestore} onDiscard={onDiscard}>
      This browser kept changes from {savedAgo(savedAt)} that never reached the server.{" "}
      {copies > 1 && `There are ${copies} copies from different tabs, and this is the newest. `}
      {behind
        ? "The post was saved again after that, by someone else or in another tab. If you restore your changes, they replace that newer version."
        : "Bring them back, or carry on from the saved version."}{" "}
      The one you don&apos;t pick stays under Revisions.
    </RestoreChangesDialog>
  );
}
