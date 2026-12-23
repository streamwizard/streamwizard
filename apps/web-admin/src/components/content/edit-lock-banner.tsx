"use client";

import { CircleAlert } from "lucide-react";
import type { ReadOnlyReason } from "@repo/cms/edit-lock";
import { Button } from "@repo/ui/components/ui/button";
import { useRestorePost } from "@/hooks/use-restore-post";

interface EditLockBannerProps {
  contentId: string;
  reason: ReadOnlyReason;
  /** There is unsaved text: whether this browser has it. Null without any. */
  held?: boolean | null;
}

export const LOCK_TITLES: Record<ReadOnlyReason, string> = {
  trash: "This post is in the trash.",
  newer: "This post was made with a newer version of the editor.",
};

function detail(reason: ReadOnlyReason, held: boolean | null): string {
  if (held === false) return "This browser couldn't store your last changes, so copy them before you go on.";
  const kept = held ? "Your last changes are kept in this browser. " : "";
  if (reason === "trash") return `${kept}Restore it to go on editing. It comes back as a draft.`;
  return `${kept || "Some of it may be missing here. "}Reload the page to edit it.`;
}

/** Why a post can only be read, with the one button that gets out of it. */
export function EditLockBanner({ contentId, reason, held = null }: EditLockBannerProps) {
  const [restoring, restore] = useRestorePost(contentId);
  return (
    <div
      role="alert"
      data-edit-lock={reason}
      className="flex flex-wrap items-center gap-3 rounded-lg border border-destructive/50 bg-destructive/5 p-3 text-sm"
    >
      <CircleAlert className="size-4 shrink-0 text-destructive" aria-hidden />
      <p className="min-w-60 flex-1">
        <strong className="font-medium">{LOCK_TITLES[reason]}</strong> {detail(reason, held)}
      </p>
      {reason === "trash" ? (
        <Button size="sm" className="h-11 md:h-8" disabled={restoring} onClick={restore}>
          Restore
        </Button>
      ) : (
        <Button size="sm" className="h-11 md:h-8" onClick={() => window.location.reload()}>
          Reload
        </Button>
      )}
    </div>
  );
}
