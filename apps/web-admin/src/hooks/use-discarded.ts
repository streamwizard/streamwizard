"use client";

import { useEffect, useEffectEvent } from "react";
import { toast } from "sonner";
import { restoreRevisionAction } from "@/actions/cms/content";
import type { MovePost } from "@/hooks/use-discard-changes";
import type { ReplaceDraft } from "@/hooks/use-draft-replacement";
import { takeHandoff } from "@/lib/cms/editor/handoff";
import { RESTORE_SETTINGS } from "@/lib/cms/restore/restore-settings";

const UNDO_MS = 10_000;

/** Tells the editor that opens after a discard what happened, and offers the discarded draft back. */
export function useDiscarded(contentId: string, move: MovePost, replace: ReplaceDraft) {
  const undo = (revisionId: string) =>
    replace("undo", async () => {
      const result = await move((lockVersion) =>
        restoreRevisionAction(contentId, lockVersion, revisionId, [...RESTORE_SETTINGS]),
      );
      if (!result || result.lockVersion === null) {
        toast.error(result?.error ?? "Couldn't save your last changes, so nothing was brought back.");
        return null;
      }
      toast.success("Your changes are back.");
      for (const note of result.notes) toast.warning(note);
      return result.lockVersion;
    });

  const tell = useEffectEvent(() => {
    const left = takeHandoff(contentId, "discarded");
    if (!left) return;
    const { keptRevisionId } = left;
    if (keptRevisionId === null) toast.success("Your draft already matched the site.");
    else
      toast.success("Changes discarded. Your draft is what's on the site again.", {
        duration: UNDO_MS,
        classNames: { actionButton: "max-md:h-11! max-md:px-4!" },
        action: { label: "Undo", onClick: () => undo(keptRevisionId) },
      });
    for (const note of left.notes) toast.warning(note);
  });
  useEffect(() => tell(), []);
}
