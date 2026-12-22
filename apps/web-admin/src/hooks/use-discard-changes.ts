"use client";

import { useState } from "react";
import { toast } from "sonner";
import { discardChangesAction } from "@/actions/cms/revisions";
import type { ReplaceDraft } from "@/hooks/use-draft-replacement";
import { leaveForEditor } from "@/lib/cms/editor/handoff";
import type { MoveRefused, MoveResult } from "@/lib/cms/editor/move";

/**
 * Saves what is unsaved, then runs the action. Null when the save failed, and
 * then the action didn't run. It doesn't run either when that save brought in
 * someone else's changes: those have to be read first.
 */
export type MovePost = <R extends MoveResult>(
  action: (lockVersion: number) => Promise<R>,
) => Promise<R | MoveRefused | null>;

/**
 * Puts a draft back to what is on the site, after a question. The editor that
 * opens on that text says what happened, with Undo (use-discarded).
 */
export function useDiscardChanges(contentId: string, move: MovePost, replace: ReplaceDraft) {
  const [open, setOpen] = useState(false);

  const discard = () =>
    replace("discard", async () => {
      const result = await move((lockVersion) => discardChangesAction({ id: contentId, lockVersion }));
      if (!result || result.lockVersion === null) {
        toast.error(result?.error ?? "Couldn't save your last changes, so nothing was discarded.");
        return null;
      }
      leaveForEditor(contentId, { kind: "discarded", keptRevisionId: result.keptRevisionId, notes: result.notes });
      return result.lockVersion;
    });

  return { open, setOpen, discard };
}
