"use client";

import { useId } from "react";
import { toast } from "sonner";
import { Label } from "@repo/ui";
import { setReaderCommentsOpenAction } from "@/actions/reader-comments/reader-comments";
import { useActionTransition } from "@/hooks/use-action-transition";
import { Switch } from "./lockable";

interface ReaderCommentsSwitchProps {
  contentId: string;
  /** Null when nobody knows. The editor holds it, because the sidebar's tabs come and go. */
  open: boolean | null;
  onChange: (open: boolean) => void;
}

/**
 * Whether readers can comment under this post. Off until someone turns it on
 * here. It saves on its own and works right away, also on a live post: it isn't
 * part of the draft, so Update, a restore or a duplicate never touches it.
 */
export function ReaderCommentsSwitch({ contentId, open, onChange }: ReaderCommentsSwitchProps) {
  const uid = useId();
  const [pending, start] = useActionTransition();

  const change = (next: boolean) =>
    start(async () => {
      const result = await setReaderCommentsOpenAction({ contentId, open: next });
      if (result.error) return void toast.error(result.error);
      onChange(next);
      toast.success(next ? "Readers can comment on this post." : "Comments are off. The ones there are aren't shown.");
    });

  return (
    <div className="flex items-start justify-between gap-3">
      <div className="space-y-1">
        <Label htmlFor={`${uid}-open`}>Reader comments</Label>
        <p id={`${uid}-hint`} className="text-xs text-muted-foreground">
          {open === null
            ? "Couldn't check whether they're on. Reload the page."
            : "Saves right away, no Update needed. You approve everyone's first comment."}
        </p>
      </div>
      <Switch
        id={`${uid}-open`}
        aria-describedby={`${uid}-hint`}
        checked={open ?? false}
        disabled={open === null || pending}
        onCheckedChange={change}
      />
    </div>
  );
}
