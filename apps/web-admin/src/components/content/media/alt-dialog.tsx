"use client";

import { useState } from "react";
import { toast } from "sonner";
import { needsAltText } from "@repo/cms";
import { Button } from "@repo/ui";
import { updateCmsAssetAction } from "@/actions/cms/media";
import {
  ResponsiveDialog,
  ResponsiveDialogContent,
  ResponsiveDialogDescription,
  ResponsiveDialogFooter,
  ResponsiveDialogHeader,
  ResponsiveDialogTitle,
} from "@/components/shared/responsive-dialog";
import { useActionTransition } from "@/hooks/use-action-transition";
import type { CmsMediaItem } from "@/lib/cms/media/media-items";
import { AltFields, type AltValue } from "./alt-fields";

interface AltDialogProps {
  item: CmsMediaItem;
  description?: string;
  /** With the image as it is now, or null when nothing was saved. */
  onClose: (saved: CmsMediaItem | null) => void;
}

const LIVE_POSTS =
  "Covers on live posts pick up the change the next time you update the post. An image inside a post keeps its own alt text: change it in the editor.";

/** Change the alt text of an image in the library. */
export function AltDialog({ item, description = LIVE_POSTS, onClose }: AltDialogProps) {
  const [value, setValue] = useState<AltValue>({ alt: item.alt, decorative: item.decorative });
  const [pending, start] = useActionTransition();

  const save = () =>
    start(async () => {
      const result = await updateCmsAssetAction(item.id, value);
      if (result.error) return void toast.error(result.error);
      toast.success("Alt text saved.");
      onClose({ ...item, alt: value.decorative ? "" : value.alt.trim(), decorative: value.decorative });
    });

  return (
    <ResponsiveDialog open onOpenChange={(open) => !open && onClose(null)}>
      <ResponsiveDialogContent className="sm:max-w-lg">
        <ResponsiveDialogHeader>
          <ResponsiveDialogTitle>Alt text</ResponsiveDialogTitle>
          <ResponsiveDialogDescription>{description}</ResponsiveDialogDescription>
        </ResponsiveDialogHeader>
        {/* eslint-disable-next-line @next/next/no-img-element -- CDN thumbnail in an internal tool */}
        <img src={item.url} alt="" className="max-h-48 w-full rounded-md border bg-muted object-contain" />
        <AltFields value={value} onChange={setValue} />
        <ResponsiveDialogFooter>
          <Button variant="ghost" onClick={() => onClose(null)} disabled={pending}>
            Cancel
          </Button>
          <Button onClick={save} disabled={pending || needsAltText(value)}>
            {pending ? "Saving…" : "Save"}
          </Button>
        </ResponsiveDialogFooter>
      </ResponsiveDialogContent>
    </ResponsiveDialog>
  );
}
